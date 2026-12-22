#!/usr/bin/env ruby
# frozen_string_literal: true

# ==============================================================================
# FrameCraft Local Studio Server (server.rb)
# Uses macOS built-in Ruby (WEBrick) + gemini-api CLI for:
#   - POST /api/expand             (Expand vague scene idea -> structured frames)
#   - POST /api/generate-image     (Generate storyboard frame via gemini-api image)
#   - POST /api/generate-character (Generate character reference portrait)
#   - GET  /api/status             (Check gemini-api CLI & auth status)
#   - Static file serving for index.html, styles.css, app.js, and /generated/*
# ==============================================================================

require 'webrick'
require 'json'
require 'open3'
require 'base64'
require 'fileutils'
require 'securerandom'
require 'tmpdir'

PORT = (ENV['PORT'] || 8765).to_i
BIND_ADDRESS = ENV['BIND_ADDRESS'] || '0.0.0.0'
ROOT_DIR = File.expand_path(__dir__)
GENERATED_DIR = File.join(ROOT_DIR, 'generated')
FileUtils.mkdir_p(GENERATED_DIR)

def find_gemini_cli
  candidates = [
    ENV['GEMINI_API_BIN'],
    File.expand_path('~/.local/bin/gemini-api'),
    '/usr/local/bin/gemini-api',
    '/opt/homebrew/bin/gemini-api',
    'gemini-api'
  ].compact

  candidates.each do |path|
    return path if File.executable?(path)
  end

  which_out, status = Open3.capture2('which', 'gemini-api')
  return which_out.strip if status.success? && !which_out.strip.empty?

  nil
end

GEMINI_BIN = find_gemini_cli

def build_env(api_key)
  env = {}
  env['PATH'] = "#{File.expand_path('~/.local/bin')}:/opt/homebrew/bin:/usr/local/bin:#{ENV['PATH']}"
  if api_key && !api_key.strip.empty?
    env['GEMINI_API_KEY'] = api_key.strip
  end
  env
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

def write_data_url_to_temp(data_url, dir, prefix)
  return nil unless data_url.is_a?(String) && data_url.start_with?('data:image/')

  match = data_url.match(%r{\Adata:image/([a-zA-Z0-9+.-]+);base64,(.+)\z}m)
  return nil unless match

  ext = match[1].downcase
  ext = 'jpg' if ext == 'jpeg'
  ext = 'png' unless %w[png jpg webp].include?(ext)

  raw = Base64.decode64(match[2])
  path = File.join(dir, "#{prefix}_#{SecureRandom.hex(4)}.#{ext}")
  File.binwrite(path, raw)
  path
end

def json_response(res, status_code, payload)
  res.status = status_code
  res['Content-Type'] = 'application/json; charset=utf-8'
  res['Access-Control-Allow-Origin'] = '*'
  res.body = JSON.generate(payload)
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
  api_key = req['X-Gemini-Api-Key']
  cli_ok = !GEMINI_BIN.nil?
  has_env_key = !(ENV['GEMINI_API_KEY'].to_s.strip.empty?)
  has_header_key = !(api_key.to_s.strip.empty?)

  whoami_configured = false
  if cli_ok && !has_env_key && !has_header_key
    out, st = Open3.capture2e(build_env(nil), GEMINI_BIN, 'whoami', '--no-interactive')
    whoami_configured = st.success? && !out.include?('[unset  ]')
  end

  json_response(res, 200, {
    cliAvailable: cli_ok,
    cliPath: GEMINI_BIN,
    authenticated: has_header_key || has_env_key || whoami_configured,
    authSource: has_header_key ? 'ui-key' : (has_env_key ? 'env' : (whoami_configured ? 'cli-config' : 'none'))
  })
end

# ------------------------------------------------------------------------------
# POST /api/expand  (Expand vague scene idea using gemini-api generate)
# ------------------------------------------------------------------------------
server.mount_proc '/api/expand' do |req, res|
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'POST'
  next json_response(res, 500, { error: 'gemini-api CLI not found on server' }) unless GEMINI_BIN

  body = parse_json_body(req)
  api_key = req['X-Gemini-Api-Key']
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
    - Create exactly #{frame_count} sequential, cinematic storyboard frames that tell this scene clearly from establishing beat to climax/resolution.
    - Vary shot sizes (EWS, WS, MLS, MS, MCU, CU, ECU, OTS, POV, INSERT), angles, and camera movements like a real director.
    - For each frame, write a rich, concrete "imagePrompt" suitable for an AI image generator. Include framing, composition, lighting, environment details, mood, visual style, and character visual details when characters are present.
    - Return ONLY valid JSON matching the requested schema.
  PROMPT

  schema_body = {
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          projectTitle: { type: 'string' },
          sceneSlug: { type: 'string' },
          expandedSummary: { type: 'string' },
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
        required: %w[projectTitle sceneSlug expandedSummary frames]
      }
    },
    store: false
  }

  Dir.mktmpdir('framecraft_expand_') do |tmpdir|
    body_path = File.join(tmpdir, 'body.json')
    File.write(body_path, JSON.generate(schema_body))

    cmd = [
      GEMINI_BIN, 'generate',
      prompt,
      '-m', text_model,
      '--stream=false',
      '-o', 'json',
      '--no-interactive',
      '--body', "@#{body_path}"
    ]

    stdout, stderr, status = Open3.capture3(build_env(api_key), *cmd)

    unless status.success?
      err_msg = stderr.strip.empty? ? stdout.strip : stderr.strip
      next json_response(res, 502, { error: "gemini-api generate failed: #{err_msg}" })
    end

    begin
      outer = JSON.parse(stdout)
      # Extract text from .steps[] model_output content
      text_parts = []
      if outer['steps'].is_a?(Array)
        outer['steps'].each do |step|
          next unless step['type'] == 'model_output' && step['content'].is_a?(Array)

          step['content'].each do |c|
            text_parts << c['text'] if c['type'] == 'text' && c['text']
          end
        end
      end
      raw_text = text_parts.join('')
      raw_text = stdout if raw_text.strip.empty?

      # Strip markdown code fences if present
      cleaned = raw_text.strip.sub(/\A```(?:json)?\s*/i, '').sub(/\s*```\z/, '')
      parsed = JSON.parse(cleaned)
      json_response(res, 200, parsed)
    rescue JSON::ParserError => e
      json_response(res, 502, {
        error: "Failed to parse Gemini JSON output: #{e.message}",
        raw: stdout[0, 1500]
      })
    end
  end
end

# ------------------------------------------------------------------------------
# POST /api/explain-frame  (Generate frame explanation in English/Tinglish/Telugu)
# ------------------------------------------------------------------------------
server.mount_proc '/api/explain-frame' do |req, res|
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'POST'
  next json_response(res, 500, { error: 'gemini-api CLI not found on server' }) unless GEMINI_BIN

  body = parse_json_body(req)
  api_key = req['X-Gemini-Api-Key']
  prompt = body['prompt'].to_s.strip
  text_model = body['textModel'].to_s.strip
  text_model = 'gemini-4-hydrogen' if text_model.empty?
  frame_image = body['frameImageDataUrl']

  if prompt.empty?
    next json_response(res, 400, { error: 'Explanation prompt is required.' })
  end

  Dir.mktmpdir('framecraft_explain_') do |tmpdir|
    cmd = [
      GEMINI_BIN, 'generate',
      prompt,
      '-m', text_model,
      '--stream=false',
      '-o', 'json',
      '--no-interactive'
    ]

    # If the frame already has a generated/uploaded image, attach it so the text model sees the actual frame!
    if frame_image.is_a?(String) && !frame_image.empty?
      img_path = nil
      if frame_image.start_with?('data:image/')
        img_path = write_data_url_to_temp(frame_image, tmpdir, 'frame_img')
      elsif frame_image.start_with?('/generated/')
        candidate = File.join(GENERATED_DIR, File.basename(frame_image))
        img_path = candidate if File.exist?(candidate)
      end
      cmd << '-i' << img_path if img_path
    end

    stdout, stderr, status = Open3.capture3(build_env(api_key), *cmd)

    unless status.success?
      err_msg = stderr.strip.empty? ? stdout.strip : stderr.strip
      next json_response(res, 502, { error: "gemini-api generate failed: #{err_msg}" })
    end

    begin
      outer = JSON.parse(stdout)
      text_parts = []
      if outer['steps'].is_a?(Array)
        outer['steps'].each do |step|
          next unless step['type'] == 'model_output' && step['content'].is_a?(Array)

          step['content'].each do |c|
            text_parts << c['text'] if c['type'] == 'text' && c['text']
          end
        end
      end
      explanation = text_parts.join('').strip
      explanation = stdout.strip if explanation.empty?

      json_response(res, 200, {
        explanation: explanation,
        model: text_model
      })
    rescue JSON::ParserError
      json_response(res, 200, {
        explanation: stdout.strip,
        model: text_model
      })
    end
  end
end

# ------------------------------------------------------------------------------
# POST /api/generate-image  (Generate storyboard frame using gemini-api image)
# ------------------------------------------------------------------------------
server.mount_proc '/api/generate-image' do |req, res|
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'POST'
  next json_response(res, 500, { error: 'gemini-api CLI not found on server' }) unless GEMINI_BIN

  body = parse_json_body(req)
  api_key = req['X-Gemini-Api-Key']
  prompt = body['prompt'].to_s.strip
  aspect_ratio = map_aspect_ratio(body['aspectRatio'])
  model = body['model'].to_s.strip
  model = 'gemini-nano-banana-3' if model.empty?
  ref_images = body['referenceImages'].is_a?(Array) ? body['referenceImages'] : []

  if prompt.empty?
    next json_response(res, 400, { error: 'Prompt is required to generate an image.' })
  end

  Dir.mktmpdir('framecraft_img_') do |tmpdir|
    cmd = [
      GEMINI_BIN, 'image',
      prompt,
      '-m', model,
      '--aspect-ratio', aspect_ratio,
      '--output-mime-type', 'image/jpeg',
      '--no-interactive',
      '-o', 'json'
    ]

    attached_refs = []
    ref_images.each_with_index do |ref, idx|
      data_url = ref.is_a?(Hash) ? ref['dataUrl'] : ref
      ref_path = write_data_url_to_temp(data_url, tmpdir, "char_ref_#{idx}")
      if ref_path
        cmd << '-i' << ref_path
        attached_refs << (ref.is_a?(Hash) ? (ref['name'] || "ref_#{idx}") : "ref_#{idx}")
      end
    end

    filename = "frame_#{Time.now.to_i}_#{SecureRandom.hex(4)}.jpg"
    out_path = File.join(GENERATED_DIR, filename)
    cmd << '--out' << out_path

    stdout, stderr, status = Open3.capture3(build_env(api_key), *cmd)

    unless status.success?
      err_msg = stderr.strip.empty? ? stdout.strip : stderr.strip
      next json_response(res, 502, { error: "gemini-api image failed: #{err_msg}" })
    end

    result_path = out_path
    begin
      meta = JSON.parse(stdout)
      result_path = meta['path'] if meta['path'] && File.exist?(meta['path'])
    rescue JSON::ParserError
      candidate = stdout.strip.lines.last&.strip
      result_path = candidate if candidate && File.exist?(candidate)
    end

    unless File.exist?(result_path)
      next json_response(res, 502, { error: 'Image file was not written by gemini-api CLI.', stdout: stdout })
    end

    rel_name = File.basename(result_path)
    final_path = File.join(GENERATED_DIR, rel_name)
    FileUtils.cp(result_path, final_path) unless File.expand_path(result_path) == File.expand_path(final_path)

    mime = rel_name.end_with?('.png') ? 'image/png' : 'image/jpeg'
    b64 = Base64.strict_encode64(File.binread(final_path))

    json_response(res, 200, {
      imageUrl: "/generated/#{rel_name}",
      dataUrl: "data:#{mime};base64,#{b64}",
      model: model,
      aspectRatio: aspect_ratio,
      attachedReferences: attached_refs
    })
  end
end

# ------------------------------------------------------------------------------
# POST /api/generate-character  (Generate character reference portrait)
# ------------------------------------------------------------------------------
server.mount_proc '/api/generate-character' do |req, res|
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'POST'
  next json_response(res, 500, { error: 'gemini-api CLI not found on server' }) unless GEMINI_BIN

  body = parse_json_body(req)
  api_key = req['X-Gemini-Api-Key']
  name = body['name'].to_s.strip
  description = body['description'].to_s.strip
  style = body['visualStyle'].to_s.strip

  if description.empty?
    next json_response(res, 400, { error: 'Character appearance description is required.' })
  end

  prompt = "Character reference sheet portrait of #{name.empty? ? 'film character' : name}: #{description}. " \
           "Clear front and 3/4 view, neutral studio lighting, crisp wardrobe and facial features for film storyboard consistency. #{style}"

  filename = "char_#{Time.now.to_i}_#{SecureRandom.hex(4)}.jpg"
  out_path = File.join(GENERATED_DIR, filename)

  cmd = [
    GEMINI_BIN, 'image',
    prompt,
    '-m', 'gemini-nano-banana-3',
    '--aspect-ratio', '1:1',
    '--output-mime-type', 'image/jpeg',
    '--out', out_path,
    '--no-interactive',
    '-o', 'json'
  ]

  stdout, stderr, status = Open3.capture3(build_env(api_key), *cmd)

  unless status.success?
    err_msg = stderr.strip.empty? ? stdout.strip : stderr.strip
    next json_response(res, 502, { error: "gemini-api image failed: #{err_msg}" })
  end

  result_path = out_path
  begin
    meta = JSON.parse(stdout)
    result_path = meta['path'] if meta['path'] && File.exist?(meta['path'])
  rescue JSON::ParserError
    # fallback to out_path
  end

  unless File.exist?(result_path)
    next json_response(res, 502, { error: 'Character reference image was not generated.' })
  end

  rel_name = File.basename(result_path)
  final_path = File.join(GENERATED_DIR, rel_name)
  FileUtils.cp(result_path, final_path) unless File.expand_path(result_path) == File.expand_path(final_path)

  mime = rel_name.end_with?('.png') ? 'image/png' : 'image/jpeg'
  b64 = Base64.strict_encode64(File.binread(final_path))

  json_response(res, 200, {
    imageUrl: "/generated/#{rel_name}",
    dataUrl: "data:#{mime};base64,#{b64}"
  })
end

trap('INT') { server.shutdown }
trap('TERM') { server.shutdown }

puts "FrameCraft Storyboard Studio running at http://127.0.0.1:#{PORT}"
puts "Using gemini-api CLI: #{GEMINI_BIN || 'NOT FOUND'}"
server.start
