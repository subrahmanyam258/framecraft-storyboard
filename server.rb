#!/usr/bin/env ruby
# frozen_string_literal: true

# ==============================================================================
# FrameCraft Studio Server (server.rb)
# Uses Ruby WEBrick + direct Gemini Interactions REST API (Net::HTTP) — no CLI:
#   - POST /api/expand             (Expand vague scene idea -> structured frames)
#   - POST /api/explain-frame      (Generate frame explanation in English/Tinglish/Telugu)
#   - POST /api/generate-image     (Generate storyboard frame via Gemini image model)
#   - POST /api/generate-character (Generate character reference portrait)
#   - GET  /api/status             (Check server & Gemini API key status)
#   - Static file serving for index.html, styles.css, app.js, and /generated/*
# ==============================================================================

require 'webrick'
require 'json'
require 'net/http'
require 'uri'
require 'base64'
require 'fileutils'
require 'securerandom'

PORT = (ENV['PORT'] || 8765).to_i
BIND_ADDRESS = ENV['BIND_ADDRESS'] || '0.0.0.0'
ROOT_DIR = File.expand_path(__dir__)
GENERATED_DIR = File.join(ROOT_DIR, 'generated')
GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'

# Paid Standard tier rates in USD per 1,000,000 tokens
MODEL_PRICING = {
  'gemini-4-hydrogen'           => { input: 1.50, output: 7.50,  image_output: 7.50 },
  'gemini-4-neon'               => { input: 3.00, output: 15.00, image_output: 15.00 },
  'gemini-4-carbon'             => { input: 4.00, output: 20.00, image_output: 20.00 },
  'gemini-3.5-flash-lite'       => { input: 0.30, output: 2.50,  image_output: 2.50 },
  'gemini-nano-banana-3'        => { input: 1.50, output: 7.50,  image_output: 30.00 },
  'gemini-nano-banana-2.1'      => { input: 1.50, output: 7.50,  image_output: 30.00 },
  'gemini-3.1-flash-lite-image' => { input: 0.25, output: 1.50,  image_output: 30.00 },
  'gemini-3-pro-image'          => { input: 2.00, output: 12.00, image_output: 120.00 }
}.freeze

DEFAULT_PRICING = { input: 1.50, output: 7.50, image_output: 30.00 }.freeze

FileUtils.mkdir_p(GENERATED_DIR)

def extract_usage(interaction, model, is_image_request: false)
  u = interaction.is_a?(Hash) && interaction['usage'].is_a?(Hash) ? interaction['usage'] : {}

  input_tokens = (u['total_input_tokens'] || u['input_tokens'] || 0).to_i
  raw_output_tokens = (u['total_output_tokens'] || u['output_tokens'] || 0).to_i
  thought_tokens = (u['total_thought_tokens'] || u['thought_tokens'] || 0).to_i

  image_output_tokens = 0
  text_output_tokens = 0
  by_modality = u['output_tokens_by_modality']

  if by_modality.is_a?(Array) && !by_modality.empty?
    by_modality.each do |entry|
      next unless entry.is_a?(Hash)

      tokens = (entry['tokens'] || 0).to_i
      if entry['modality'].to_s.downcase == 'image'
        image_output_tokens += tokens
      else
        text_output_tokens += tokens
      end
    end
  elsif is_image_request
    image_output_tokens = raw_output_tokens
  else
    text_output_tokens = raw_output_tokens
  end

  output_tokens = raw_output_tokens + thought_tokens
  total_tokens = (u['total_tokens'] || (input_tokens + output_tokens)).to_i
  total_tokens = input_tokens + output_tokens if total_tokens < input_tokens + output_tokens

  rates = MODEL_PRICING[model] || DEFAULT_PRICING
  input_cost = (input_tokens / 1_000_000.0) * rates[:input]
  text_out_cost = ((text_output_tokens + thought_tokens) / 1_000_000.0) * rates[:output]
  image_out_cost = (image_output_tokens / 1_000_000.0) * rates[:image_output]
  cost_usd = (input_cost + text_out_cost + image_out_cost).round(8)

  {
    model: model,
    inputTokens: input_tokens,
    outputTokens: output_tokens,
    textOutputTokens: text_output_tokens,
    imageOutputTokens: image_output_tokens,
    thoughtTokens: thought_tokens,
    totalTokens: total_tokens,
    costUsd: cost_usd
  }
end

def resolve_api_key(req)
  header_key = req['X-Gemini-Api-Key'].to_s.strip
  return [header_key, 'ui-key'] unless header_key.empty?

  env_key = ENV['GEMINI_API_KEY'].to_s.strip
  return [env_key, 'env'] unless env_key.empty?

  [nil, 'none']
end

def map_aspect_ratio(ratio_str)
  case ratio_str.to_s
  when '2.39'   then '21:9'
  when '1.85'   then '16:9'
  when '1.7778' then '16:9'
  when '1.3333' then '4:3'
  when '0.5625' then '9:16'
  when '1'      then '1:1'
  else '16:9'
  end
end

def parse_image_input(image_ref)
  return nil unless image_ref.is_a?(String) && !image_ref.strip.empty?

  if image_ref.start_with?('data:image/')
    match = image_ref.match(%r{\Adata:(image/[a-zA-Z0-9+.-]+);base64,(.+)\z}m)
    return nil unless match

    return {
      type: 'image',
      mime_type: match[1].downcase,
      data: match[2].gsub(/\s+/, '')
    }
  elsif image_ref.start_with?('/generated/')
    candidate = File.join(GENERATED_DIR, File.basename(image_ref))
    return nil unless File.exist?(candidate)

    ext = File.extname(candidate).downcase
    mime = case ext
           when '.png'  then 'image/png'
           when '.webp' then 'image/webp'
           else 'image/jpeg'
           end
    return {
      type: 'image',
      mime_type: mime,
      data: Base64.strict_encode64(File.binread(candidate))
    }
  end

  nil
end

def call_gemini_interactions(api_key, payload, max_attempts: 2)
  uri = URI.parse(GEMINI_INTERACTIONS_URL)
  attempt = 0

  loop do
    attempt += 1
    begin
      http = Net::HTTP.new(uri.host, uri.port)
      http.use_ssl = true
      http.open_timeout = 15
      http.read_timeout = 180

      request = Net::HTTP::Post.new(uri.request_uri)
      request['Content-Type'] = 'application/json'
      request['x-goog-api-key'] = api_key
      request.body = JSON.generate(payload)

      response = http.request(request)
      parsed = begin
        JSON.parse(response.body.to_s)
      rescue JSON::ParserError
        nil
      end

      unless response.is_a?(Net::HTTPSuccess)
        err_detail = if parsed.is_a?(Hash)
                       parsed.dig('error', 'message') || parsed['message'] || response.body.to_s[0, 500]
                     else
                       response.body.to_s[0, 500]
                     end
        status_code = response.code.to_i
        if [429, 500, 502, 503, 504].include?(status_code) && attempt < max_attempts
          sleep(1.2 * attempt)
          next
        end
        mapped_status = [400, 401, 403, 404, 429].include?(status_code) ? status_code : 502
        return [nil, "Gemini API error (#{status_code}): #{err_detail}", mapped_status]
      end

      unless parsed.is_a?(Hash)
        if attempt < max_attempts
          sleep(1.0 * attempt)
          next
        end
        return [nil, 'Gemini API returned non-JSON response.', 502]
      end

      return [parsed, nil, 200]
    rescue Net::OpenTimeout, Net::ReadTimeout => e
      if attempt < max_attempts
        sleep(1.5 * attempt)
        next
      end
      return [nil, "Gemini API request timed out: #{e.message}", 504]
    rescue StandardError => e
      if attempt < max_attempts
        sleep(1.0 * attempt)
        next
      end
      return [nil, "Gemini API request failed: #{e.message}", 502]
    end
  end
end

def extract_json_object(raw_text)
  cleaned = raw_text.to_s.strip.sub(/\A```(?:json)?\s*/i, '').sub(/\s*```\z/, '')
  return JSON.parse(cleaned)
rescue JSON::ParserError
  first_brace = cleaned.index('{')
  last_brace = cleaned.rindex('}')
  if first_brace && last_brace && last_brace > first_brace
    return JSON.parse(cleaned[first_brace..last_brace])
  end
  raise
end

def extract_text_from_interaction(interaction)
  parts = []
  if interaction['steps'].is_a?(Array)
    interaction['steps'].each do |step|
      next unless step['type'] == 'model_output' && step['content'].is_a?(Array)

      step['content'].each do |block|
        parts << block['text'] if block['type'] == 'text' && block['text']
      end
    end
  end
  parts.join('')
end

def extract_image_from_interaction(interaction)
  last_image = nil
  if interaction['steps'].is_a?(Array)
    interaction['steps'].each do |step|
      next unless step['type'] == 'model_output' && step['content'].is_a?(Array)

      step['content'].each do |block|
        if block['type'] == 'image' && block['data'].is_a?(String) && !block['data'].empty?
          last_image = {
            data: block['data'],
            mime_type: block['mime_type'] || 'image/jpeg'
          }
        end
      end
    end
  end
  last_image
end

def save_generated_image(prefix, image_hash)
  mime = image_hash[:mime_type].to_s.downcase
  ext = case mime
        when 'image/png'  then 'png'
        when 'image/webp' then 'webp'
        else 'jpg'
        end
  mime = 'image/jpeg' if ext == 'jpg' && mime.empty?

  filename = "#{prefix}_#{Time.now.to_i}_#{SecureRandom.hex(4)}.#{ext}"
  out_path = File.join(GENERATED_DIR, filename)
  raw = Base64.decode64(image_hash[:data])
  File.binwrite(out_path, raw)

  b64 = Base64.strict_encode64(raw)
  {
    imageUrl: "/generated/#{filename}",
    dataUrl: "data:#{mime};base64,#{b64}"
  }
end

def json_response(res, status_code, payload)
  res.status = status_code
  res['Content-Type'] = 'application/json; charset=utf-8'
  res['Access-Control-Allow-Origin'] = '*'
  res['Access-Control-Allow-Headers'] = 'Content-Type, X-Gemini-Api-Key'
  res['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
  res.body = JSON.generate(payload)
end

def handle_options?(req, res)
  return false unless req.request_method == 'OPTIONS'

  res.status = 204
  res['Access-Control-Allow-Origin'] = '*'
  res['Access-Control-Allow-Headers'] = 'Content-Type, X-Gemini-Api-Key'
  res['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
  res.body = ''
  true
end

def parse_json_body(req)
  JSON.parse(req.body.to_s)
rescue JSON::ParserError
  {}
end

server = WEBrick::HTTPServer.new(
  Port: PORT,
  BindAddress: BIND_ADDRESS,
  DocumentRoot: ROOT_DIR,
  AccessLog: [[$stderr, WEBrick::AccessLog::COMMON_LOG_FORMAT]]
)

# ------------------------------------------------------------------------------
# GET /api/status
# ------------------------------------------------------------------------------
server.mount_proc '/api/status' do |req, res|
  next if handle_options?(req, res)

  api_key, auth_source = resolve_api_key(req)

  json_response(res, 200, {
    apiReady: true,
    cliAvailable: true,
    mode: 'rest-api',
    endpoint: GEMINI_INTERACTIONS_URL,
    authenticated: !api_key.nil?,
    authSource: auth_source
  })
end

# ------------------------------------------------------------------------------
# POST /api/expand  (Expand vague scene idea via Gemini REST API)
# ------------------------------------------------------------------------------
server.mount_proc '/api/expand' do |req, res|
  next if handle_options?(req, res)
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'POST'

  api_key, = resolve_api_key(req)
  unless api_key
    next json_response(res, 401, {
      error: 'No Gemini API key configured. Paste your API key in Gemini API Settings or set GEMINI_API_KEY on the server.'
    })
  end

  body = parse_json_body(req)
  vague_input = body['vagueInput'].to_s.strip
  text_model = body['textModel'].to_s.strip
  text_model = 'gemini-4-hydrogen' if text_model.empty?
  frame_count = [[body['frameCount'].to_i, 2].max, 12].min
  visual_style = body['visualStyle'].to_s.strip
  visual_style = 'Cinematic film still, moody lighting, 35mm movie cinematography' if visual_style.empty?
  characters = body['characters'].is_a?(Array) ? body['characters'] : []

  if vague_input.empty?
    next json_response(res, 400, { error: 'Please provide a scene idea or vague description to expand.' })
  end

  char_context = if characters.empty?
                   'No specific characters pre-defined; invent fitting characters if needed.'
                 else
                   characters.map { |c| "- #{c['name']}: #{c['description']}" }.join("\n")
                 end

  prompt = <<~PROMPT
    You are an expert film director, cinematographer, and storyboard artist.
    Expand the following vague movie scene idea into a detailed #{frame_count}-frame visual storyboard sequence.

    Vague Scene Idea:
    "#{vague_input}"

    Visual Style for Image Generation:
    #{visual_style}

    Defined Characters (use their exact names in characterNames when they appear in a frame):
    #{char_context}

    Requirements:
    - First define a concise "environmentBible" locking down the exact location, architecture, surroundings (e.g. isolated house with no neighboring buildings, interior room layout, furniture), weather, lighting, and color palette that MUST remain visually identical across every frame.
    - Create exactly #{frame_count} sequential, cinematic storyboard frames that tell this scene clearly from establishing beat to climax/resolution.
    - Keep spatial and environment continuity strictly consistent with the environmentBible across every frame.
    - Vary shot sizes (EWS, WS, MLS, MS, MCU, CU, ECU, OTS, POV, INSERT), angles, and camera movements like a real director.
    - For each frame, write a rich, concrete "action" describing exact staging, character positions/orientation, and visual beats, and a matching "imagePrompt" suitable for an AI image generator.
    - Return ONLY valid JSON matching the requested schema.
  PROMPT

  payload = {
    model: text_model,
    input: [
      { type: 'text', text: prompt }
    ],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          projectTitle: { type: 'string' },
          sceneSlug: { type: 'string' },
          expandedSummary: { type: 'string' },
          environmentBible: { type: 'string' },
          frames: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                size: { type: 'string', enum: %w[EWS WS MLS MS MCU CU ECU OTS POV INSERT] },
                angle: { type: 'string', enum: ['Eye Level', 'Low Angle', 'High Angle', 'Dutch Tilt', "Bird's Eye", "Worm's Eye"] },
                movement: { type: 'string', enum: ['Static', 'Pan', 'Tilt', 'Dolly In', 'Dolly Out', 'Tracking', 'Steadicam', 'Crane', 'Handheld', 'Whip Pan'] },
                lens: { type: 'string', enum: %w[18mm 24mm 35mm 50mm 85mm 135mm Anamorphic] },
                duration: { type: 'number' },
                action: { type: 'string' },
                dialogue: { type: 'string' },
                characterNames: { type: 'array', items: { type: 'string' } },
                imagePrompt: { type: 'string' }
              },
              required: %w[size angle movement lens duration action dialogue characterNames imagePrompt]
            }
          }
        },
        required: %w[projectTitle sceneSlug expandedSummary environmentBible frames]
      }
    },
    store: false
  }

  interaction, err_msg, status_code = call_gemini_interactions(api_key, payload)
  next json_response(res, status_code, { error: err_msg, model: text_model }) if err_msg

  usage = extract_usage(interaction, text_model, is_image_request: false)
  raw_text = extract_text_from_interaction(interaction)

  begin
    parsed = extract_json_object(raw_text)
    parsed['model'] = text_model
    parsed['usage'] = usage
    json_response(res, 200, parsed)
  rescue JSON::ParserError => e
    json_response(res, 502, {
      error: "Failed to parse Gemini JSON output: #{e.message}",
      raw: raw_text[0, 1500],
      model: text_model,
      usage: usage
    })
  end
end

# ------------------------------------------------------------------------------
# POST /api/explain-frame  (Generate frame explanation in English/Tinglish/Telugu)
# ------------------------------------------------------------------------------
server.mount_proc '/api/explain-frame' do |req, res|
  next if handle_options?(req, res)
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'POST'

  api_key, = resolve_api_key(req)
  unless api_key
    next json_response(res, 401, {
      error: 'No Gemini API key configured. Paste your API key in Gemini API Settings or set GEMINI_API_KEY on the server.'
    })
  end

  body = parse_json_body(req)
  prompt = body['prompt'].to_s.strip
  text_model = body['textModel'].to_s.strip
  text_model = 'gemini-4-hydrogen' if text_model.empty?
  frame_image = body['frameImageDataUrl']

  if prompt.empty?
    next json_response(res, 400, { error: 'Explanation prompt is required.' })
  end

  input_parts = [{ type: 'text', text: prompt }]
  img_part = parse_image_input(frame_image)
  input_parts << img_part if img_part

  payload = {
    model: text_model,
    input: input_parts,
    store: false
  }

  interaction, err_msg, status_code = call_gemini_interactions(api_key, payload)
  next json_response(res, status_code, { error: err_msg, model: text_model }) if err_msg

  usage = extract_usage(interaction, text_model, is_image_request: false)
  explanation = extract_text_from_interaction(interaction).strip
  if explanation.empty?
    next json_response(res, 502, {
      error: 'Gemini returned an empty explanation.',
      model: text_model,
      usage: usage
    })
  end

  json_response(res, 200, {
    explanation: explanation,
    model: text_model,
    usage: usage
  })
end

# ------------------------------------------------------------------------------
# POST /api/generate-image  (Generate storyboard frame via Gemini REST API)
# ------------------------------------------------------------------------------
server.mount_proc '/api/generate-image' do |req, res|
  next if handle_options?(req, res)
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'POST'

  api_key, = resolve_api_key(req)
  unless api_key
    next json_response(res, 401, {
      error: 'No Gemini API key configured. Paste your API key in Gemini API Settings or set GEMINI_API_KEY on the server.'
    })
  end

  body = parse_json_body(req)
  prompt = body['prompt'].to_s.strip
  aspect_ratio = map_aspect_ratio(body['aspectRatio'])
  model = body['model'].to_s.strip
  model = 'gemini-nano-banana-3' if model.empty?
  ref_images = body['referenceImages'].is_a?(Array) ? body['referenceImages'] : []

  if prompt.empty?
    next json_response(res, 400, { error: 'Prompt is required to generate an image.' })
  end

  input_parts = [{ type: 'text', text: prompt }]
  attached_refs = []

  ref_images.each_with_index do |ref, idx|
    data_url = ref.is_a?(Hash) ? ref['dataUrl'] : ref
    img_part = parse_image_input(data_url)
    next unless img_part

    ref_name = ref.is_a?(Hash) ? (ref['name'] || "ref_#{idx}") : "ref_#{idx}"
    ref_role = ref.is_a?(Hash) ? ref['role'].to_s : 'character'
    label = if ref_role == 'continuity'
              "Location & lighting continuity reference (#{ref_name}): keep the exact same architecture, surroundings, weather, and color palette from this reference, but strictly follow THIS frame's new camera angle, shot size, character orientation, and any revision instructions — do NOT copy old character poses or unwanted figures."
            else
              "Character appearance reference for #{ref_name} (match face, hair, and wardrobe while strictly obeying the frame's new pose, direction, and composition):"
            end
    input_parts << { type: 'text', text: label }
    input_parts << img_part
    attached_refs << ref_name
  end

  payload = {
    model: model,
    input: input_parts,
    response_format: {
      type: 'image',
      mime_type: 'image/jpeg',
      aspect_ratio: aspect_ratio
    },
    store: false
  }

  interaction, err_msg, status_code = call_gemini_interactions(api_key, payload)
  next json_response(res, status_code, { error: err_msg, model: model }) if err_msg

  usage = extract_usage(interaction, model, is_image_request: true)
  image_hash = extract_image_from_interaction(interaction)
  unless image_hash
    text_fallback = extract_text_from_interaction(interaction).strip
    detail = text_fallback.empty? ? 'No image returned by Gemini API.' : "Gemini returned text instead of an image: #{text_fallback[0, 300]}"
    next json_response(res, 502, {
      error: detail,
      model: model,
      usage: usage
    })
  end

  saved = save_generated_image('frame', image_hash)

  json_response(res, 200, {
    imageUrl: saved[:imageUrl],
    dataUrl: saved[:dataUrl],
    model: model,
    aspectRatio: aspect_ratio,
    attachedReferences: attached_refs,
    usage: usage
  })
end

# ------------------------------------------------------------------------------
# POST /api/generate-character  (Generate character reference portrait)
# ------------------------------------------------------------------------------
server.mount_proc '/api/generate-character' do |req, res|
  next if handle_options?(req, res)
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'POST'

  api_key, = resolve_api_key(req)
  unless api_key
    next json_response(res, 401, {
      error: 'No Gemini API key configured. Paste your API key in Gemini API Settings or set GEMINI_API_KEY on the server.'
    })
  end

  body = parse_json_body(req)
  name = body['name'].to_s.strip
  description = body['description'].to_s.strip
  style = body['visualStyle'].to_s.strip
  model = body['model'].to_s.strip
  model = 'gemini-nano-banana-3' if model.empty?

  if description.empty?
    next json_response(res, 400, { error: 'Character appearance description is required.' })
  end

  prompt = "Character reference sheet portrait of #{name.empty? ? 'film character' : name}: #{description}. " \
           "Clear front and 3/4 view, neutral studio lighting, crisp wardrobe and facial features for film storyboard consistency. #{style}"

  payload = {
    model: model,
    input: [
      { type: 'text', text: prompt }
    ],
    response_format: {
      type: 'image',
      mime_type: 'image/jpeg',
      aspect_ratio: '1:1'
    },
    store: false
  }

  interaction, err_msg, status_code = call_gemini_interactions(api_key, payload)
  next json_response(res, status_code, { error: err_msg, model: model }) if err_msg

  usage = extract_usage(interaction, model, is_image_request: true)
  image_hash = extract_image_from_interaction(interaction)
  unless image_hash
    next json_response(res, 502, {
      error: 'Character reference image was not returned by Gemini API.',
      model: model,
      usage: usage
    })
  end

  saved = save_generated_image('char', image_hash)

  json_response(res, 200, {
    imageUrl: saved[:imageUrl],
    dataUrl: saved[:dataUrl],
    model: model,
    usage: usage
  })
end

trap('INT') { server.shutdown }
trap('TERM') { server.shutdown }

puts "FrameCraft Storyboard Studio running at http://#{BIND_ADDRESS}:#{PORT}"
puts "Mode: Direct Gemini Interactions REST API (#{GEMINI_INTERACTIONS_URL})"
puts "Server GEMINI_API_KEY env: #{ENV['GEMINI_API_KEY'].to_s.strip.empty? ? 'not set (will use UI key)' : 'configured'}"
server.start
