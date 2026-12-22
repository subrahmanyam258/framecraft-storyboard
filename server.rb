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
require 'time'
require 'cgi'

PORT = (ENV['PORT'] || 8765).to_i
BIND_ADDRESS = ENV['BIND_ADDRESS'] || '0.0.0.0'
ROOT_DIR = File.expand_path(__dir__)
GENERATED_DIR = File.join(ROOT_DIR, 'generated')
USAGE_LOG_FILE = ENV['USAGE_LOG_FILE'] || File.join(ROOT_DIR, 'usage_log.jsonl')
GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'

# Cost protection & usage reporting config
# Defaults protect your server GEMINI_API_KEY ($5/day, $25 total uptime cap). Set to 0 to disable.
MAX_DAILY_COST_USD = ENV['MAX_DAILY_COST_USD'].to_s.strip.empty? ? 5.0 : ENV['MAX_DAILY_COST_USD'].to_f
MAX_TOTAL_COST_USD = ENV['MAX_TOTAL_COST_USD'].to_s.strip.empty? ? 25.0 : ENV['MAX_TOTAL_COST_USD'].to_f
USD_TO_INR = ENV['USD_TO_INR'].to_s.strip.empty? ? 85.0 : ENV['USD_TO_INR'].to_f
ADMIN_TOKEN = ENV['ADMIN_TOKEN'].to_s.strip
USAGE_WEBHOOK_URL = ENV['USAGE_WEBHOOK_URL'].to_s.strip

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

USAGE_MUTEX = Mutex.new
USAGE_EVENTS = []

def current_ist_date(now_utc = Time.now.utc)
  (now_utc + 19_800).strftime('%Y-%m-%d')
end

def load_usage_log_from_disk
  return unless File.exist?(USAGE_LOG_FILE)

  File.readlines(USAGE_LOG_FILE).each do |line|
    line = line.strip
    next if line.empty?

    parsed = JSON.parse(line)
    USAGE_EVENTS << parsed if parsed.is_a?(Hash)
  rescue JSON::ParserError
    next
  end
rescue StandardError => e
  $stderr.puts "[USAGE] Could not load #{USAGE_LOG_FILE}: #{e.message}"
end

load_usage_log_from_disk

def post_usage_webhook_async(event)
  return if USAGE_WEBHOOK_URL.empty?

  Thread.new do
    begin
      uri = URI.parse(USAGE_WEBHOOK_URL)
      payload = JSON.generate(event)
      redirects = 0
      loop do
        http = Net::HTTP.new(uri.host, uri.port)
        http.use_ssl = (uri.scheme == 'https')
        http.open_timeout = 8
        http.read_timeout = 15
        req = Net::HTTP::Post.new(uri.request_uri)
        req['Content-Type'] = 'application/json'
        req.body = payload
        resp = http.request(req)
        if resp.is_a?(Net::HTTPRedirection) && resp['location'] && redirects < 3
          uri = URI.parse(resp['location'])
          redirects += 1
          next
        end
        break
      end
    rescue StandardError => e
      $stderr.puts "[USAGE] Webhook forward failed: #{e.message}"
    end
  end
end

def compute_server_key_spend
  today = current_ist_date
  daily_usd = 0.0
  total_usd = 0.0
  USAGE_MUTEX.synchronize do
    USAGE_EVENTS.each do |ev|
      next unless ev['authSource'] == 'env'

      c = ev['costUsd'].to_f
      total_usd += c
      daily_usd += c if ev['dateIst'] == today
    end
  end
  [daily_usd.round(6), total_usd.round(6)]
end

def check_budget_error(auth_source)
  return nil unless auth_source == 'env'

  daily_usd, total_usd = compute_server_key_spend
  if MAX_DAILY_COST_USD.positive? && daily_usd >= MAX_DAILY_COST_USD
    return "Daily server API budget reached ($#{format('%.4f', daily_usd)} / $#{format('%.2f', MAX_DAILY_COST_USD)}). Paste your own Gemini API key in Settings to continue, or wait until tomorrow (IST)."
  end
  if MAX_TOTAL_COST_USD.positive? && total_usd >= MAX_TOTAL_COST_USD
    return "Total server API test budget reached ($#{format('%.4f', total_usd)} / $#{format('%.2f', MAX_TOTAL_COST_USD)}). Paste your own Gemini API key in Settings to continue."
  end
  nil
end

def record_server_usage(action:, model:, auth_source:, usage:, ok:, error: '')
  now = Time.now.utc
  u = usage.is_a?(Hash) ? usage : {}
  cost_usd = (u[:costUsd] || u['costUsd'] || 0.0).to_f.round(8)
  cost_inr = (cost_usd * USD_TO_INR).round(4)

  event = {
    'tsUtc' => now.iso8601,
    'dateIst' => current_ist_date(now),
    'action' => action.to_s,
    'model' => (u[:model] || u['model'] || model).to_s,
    'authSource' => auth_source.to_s,
    'inputTokens' => (u[:inputTokens] || u['inputTokens'] || 0).to_i,
    'outputTokens' => (u[:outputTokens] || u['outputTokens'] || 0).to_i,
    'thoughtTokens' => (u[:thoughtTokens] || u['thoughtTokens'] || 0).to_i,
    'imageOutputTokens' => (u[:imageOutputTokens] || u['imageOutputTokens'] || 0).to_i,
    'totalTokens' => (u[:totalTokens] || u['totalTokens'] || 0).to_i,
    'costUsd' => cost_usd,
    'costInr' => cost_inr,
    'status' => ok ? 'OK' : 'ERR',
    'error' => ok ? '' : error.to_s[0, 200]
  }

  USAGE_MUTEX.synchronize do
    USAGE_EVENTS << event
    begin
      File.open(USAGE_LOG_FILE, 'a') { |f| f.puts(JSON.generate(event)) }
    rescue StandardError => e
      $stderr.puts "[USAGE] Disk append failed: #{e.message}"
    end
  end

  $stderr.puts "[USAGE] #{event['dateIst']} #{event['action']} model=#{event['model']} key=#{event['authSource']} in=#{event['inputTokens']} out=#{event['outputTokens']} img=#{event['imageOutputTokens']} cost=$#{format('%.4f', cost_usd)} (INR #{format('%.2f', cost_inr)}) status=#{event['status']}"
  post_usage_webhook_async(event)
  event
end

def build_usage_summary
  today = current_ist_date
  totals = {
    totalCalls: 0,
    serverKeyCalls: 0,
    failedCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    thoughtTokens: 0,
    imageOutputTokens: 0,
    totalTokens: 0,
    totalCostUsd: 0.0,
    serverKeyCostUsd: 0.0,
    dailyServerKeyCostUsd: 0.0
  }
  by_model = {}
  by_day = {}
  recent = []

  USAGE_MUTEX.synchronize do
    USAGE_EVENTS.each do |ev|
      totals[:totalCalls] += 1
      totals[:serverKeyCalls] += 1 if ev['authSource'] == 'env'
      totals[:failedCalls] += 1 unless ev['status'] == 'OK'
      totals[:inputTokens] += ev['inputTokens'].to_i
      totals[:outputTokens] += ev['outputTokens'].to_i
      totals[:thoughtTokens] += ev['thoughtTokens'].to_i
      totals[:imageOutputTokens] += ev['imageOutputTokens'].to_i
      totals[:totalTokens] += ev['totalTokens'].to_i
      c = ev['costUsd'].to_f
      totals[:totalCostUsd] += c
      if ev['authSource'] == 'env'
        totals[:serverKeyCostUsd] += c
        totals[:dailyServerKeyCostUsd] += c if ev['dateIst'] == today
      end

      m = ev['model'].to_s
      by_model[m] ||= { calls: 0, inputTokens: 0, outputTokens: 0, imageOutputTokens: 0, costUsd: 0.0 }
      by_model[m][:calls] += 1
      by_model[m][:inputTokens] += ev['inputTokens'].to_i
      by_model[m][:outputTokens] += ev['outputTokens'].to_i
      by_model[m][:imageOutputTokens] += ev['imageOutputTokens'].to_i
      by_model[m][:costUsd] += c

      d = ev['dateIst'].to_s
      by_day[d] ||= { calls: 0, serverKeyCalls: 0, totalTokens: 0, costUsd: 0.0, serverKeyCostUsd: 0.0 }
      by_day[d][:calls] += 1
      by_day[d][:serverKeyCalls] += 1 if ev['authSource'] == 'env'
      by_day[d][:totalTokens] += ev['totalTokens'].to_i
      by_day[d][:costUsd] += c
      by_day[d][:serverKeyCostUsd] += c if ev['authSource'] == 'env'
    end
    recent = USAGE_EVENTS.last(100).reverse
  end

  by_model.each_value { |v| v[:costUsd] = v[:costUsd].round(6); v[:costInr] = (v[:costUsd] * USD_TO_INR).round(2) }
  by_day.each_value do |v|
    v[:costUsd] = v[:costUsd].round(6)
    v[:serverKeyCostUsd] = v[:serverKeyCostUsd].round(6)
    v[:serverKeyCostInr] = (v[:serverKeyCostUsd] * USD_TO_INR).round(2)
  end

  totals[:totalCostUsd] = totals[:totalCostUsd].round(6)
  totals[:totalCostInr] = (totals[:totalCostUsd] * USD_TO_INR).round(2)
  totals[:serverKeyCostUsd] = totals[:serverKeyCostUsd].round(6)
  totals[:serverKeyCostInr] = (totals[:serverKeyCostUsd] * USD_TO_INR).round(2)
  totals[:dailyServerKeyCostUsd] = totals[:dailyServerKeyCostUsd].round(6)
  totals[:dailyServerKeyCostInr] = (totals[:dailyServerKeyCostUsd] * USD_TO_INR).round(2)

  {
    todayIst: today,
    usdToInr: USD_TO_INR,
    budget: {
      dailySpentUsd: totals[:dailyServerKeyCostUsd],
      dailyCapUsd: MAX_DAILY_COST_USD,
      remainingDailyUsd: MAX_DAILY_COST_USD.positive? ? [MAX_DAILY_COST_USD - totals[:dailyServerKeyCostUsd], 0.0].max.round(6) : nil,
      totalSpentUsd: totals[:serverKeyCostUsd],
      totalCapUsd: MAX_TOTAL_COST_USD,
      webhookConfigured: !USAGE_WEBHOOK_URL.empty?
    },
    totals: totals,
    byModel: by_model,
    byDay: by_day.sort.reverse.to_h,
    recentCalls: recent
  }
end

def authorized_admin?(req)
  return true if ADMIN_TOKEN.empty?

  q_token = req.query['token'].to_s.strip
  h_token = req['X-Admin-Token'].to_s.strip
  q_token == ADMIN_TOKEN || h_token == ADMIN_TOKEN
end

def csv_escape(val)
  str = val.to_s
  if str.include?(',') || str.include?('"') || str.include?("\n")
    "\"#{str.gsub('"', '""')}\""
  else
    str
  end
end

def render_usage_csv
  header = 'Timestamp (UTC),Date (IST),Action,Model,Key Source,Input Tokens,Output Tokens,Thought Tokens,Image Tokens,Total Tokens,Cost (USD),Cost (INR),Status,Error'
  rows = [header]
  USAGE_MUTEX.synchronize do
    USAGE_EVENTS.each do |ev|
      rows << [
        ev['tsUtc'], ev['dateIst'], ev['action'], ev['model'], ev['authSource'],
        ev['inputTokens'], ev['outputTokens'], ev['thoughtTokens'], ev['imageOutputTokens'],
        ev['totalTokens'], format('%.6f', ev['costUsd'].to_f), format('%.2f', ev['costInr'].to_f),
        ev['status'], ev['error']
      ].map { |v| csv_escape(v) }.join(',')
    end
  end
  rows.join("\n") + "\n"
end

def render_usage_html(summary, token_param = '')
  t = summary[:totals]
  b = summary[:budget]
  qs = token_param.empty? ? '' : "&token=#{CGI.escape(token_param)}"
  pct = b[:dailyCapUsd].to_f.positive? ? [[(b[:dailySpentUsd] / b[:dailyCapUsd]) * 100.0, 100.0].min, 0.0].max : 0.0
  bar_color = pct >= 85 ? '#ef4444' : (pct >= 55 ? '#f59e0b' : '#22c55e')

  model_rows = summary[:byModel].sort_by { |_, v| -v[:costUsd] }.map do |m, v|
    "<tr><td>#{CGI.escapeHTML(m)}</td><td class='num'>#{v[:calls]}</td><td class='num'>#{v[:inputTokens]}</td><td class='num'>#{v[:outputTokens]}</td><td class='num'>#{v[:imageOutputTokens]}</td><td class='num accent'>$#{format('%.4f', v[:costUsd])} (&#8377;#{format('%.2f', v[:costInr])})</td></tr>"
  end.join
  model_rows = "<tr><td colspan='6' class='muted'>No API calls logged yet.</td></tr>" if model_rows.empty?

  day_rows = summary[:byDay].map do |d, v|
    "<tr><td>#{CGI.escapeHTML(d)}</td><td class='num'>#{v[:calls]} (#{v[:serverKeyCalls]} yours)</td><td class='num'>#{v[:totalTokens]}</td><td class='num accent'>$#{format('%.4f', v[:serverKeyCostUsd])} (&#8377;#{format('%.2f', v[:serverKeyCostInr])})</td></tr>"
  end.join
  day_rows = "<tr><td colspan='4' class='muted'>No daily records yet.</td></tr>" if day_rows.empty?

  recent_rows = summary[:recentCalls].first(40).map do |ev|
    tag_cls = ev['status'] == 'OK' ? 'ok' : 'err'
    key_tag = ev['authSource'] == 'env' ? 'YOUR KEY' : 'USER KEY'
    "<tr><td>#{CGI.escapeHTML(ev['tsUtc'].to_s.sub('T', ' ').sub('Z', ''))}</td><td>#{CGI.escapeHTML(ev['action'])}</td><td>#{CGI.escapeHTML(ev['model'])}</td><td>#{key_tag}</td><td class='num'>#{ev['inputTokens']} / #{ev['outputTokens']}</td><td class='num accent'>$#{format('%.4f', ev['costUsd'].to_f)}</td><td><span class='tag #{tag_cls}'>#{CGI.escapeHTML(ev['status'])}</span></td></tr>"
  end.join
  recent_rows = "<tr><td colspan='7' class='muted'>No calls logged yet.</td></tr>" if recent_rows.empty?

  <<~HTML
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>FrameCraft Server Usage &amp; Cost</title>
      <style>
        body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f1218; color: #e6eaf2; padding: 18px; }
        .wrap { max-width: 960px; margin: 0 auto; }
        .top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
        h1 { font-size: 20px; margin: 0; }
        .sub { color: #94a3b8; font-size: 12.5px; margin-top: 4px; }
        .btns { display: flex; gap: 8px; }
        .btn { background: #1e2430; color: #e6eaf2; border: 1px solid #30394b; border-radius: 8px; padding: 7px 12px; font-size: 12.5px; text-decoration: none; cursor: pointer; }
        .btn.primary { background: #e5a93b; color: #111; border-color: #e5a93b; font-weight: 600; }
        .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-bottom: 18px; }
        .card { background: #171c26; border: 1px solid #283042; border-radius: 10px; padding: 14px; }
        .label { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #94a3b8; }
        .val { font-size: 22px; font-weight: 700; margin-top: 6px; color: #fff; }
        .val.accent { color: #f5b942; }
        .small { font-size: 12px; color: #94a3b8; margin-top: 4px; }
        .bar-bg { height: 7px; background: #262f40; border-radius: 99px; overflow: hidden; margin-top: 8px; }
        .bar-fill { height: 100%; background: #{bar_color}; width: #{format('%.1f', pct)}%; }
        h2 { font-size: 14px; margin: 18px 0 8px; color: #cbd5e1; }
        .tbl-wrap { overflow-x: auto; background: #171c26; border: 1px solid #283042; border-radius: 10px; }
        table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
        th, td { padding: 9px 11px; border-bottom: 1px solid #242c3b; text-align: left; }
        th { color: #94a3b8; font-weight: 600; font-size: 11px; text-transform: uppercase; }
        td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
        td.accent { color: #f5b942; font-weight: 600; }
        .muted { color: #64748b; text-align: center; }
        .tag { padding: 2px 6px; border-radius: 4px; font-size: 10.5px; font-weight: 700; }
        .tag.ok { background: rgba(34,197,94,.16); color: #4ade80; }
        .tag.err { background: rgba(239,68,68,.16); color: #f87171; }
      </style>
    </head>
    <body>
      <div class="wrap">
        <div class="top">
          <div>
            <h1>FrameCraft — Server Token Usage &amp; Cost</h1>
            <div class="sub">Today (IST): #{CGI.escapeHTML(summary[:todayIst])} &bull; Google Sheet Webhook: #{b[:webhookConfigured] ? 'Connected' : 'Not configured (using server log)'}</div>
          </div>
          <div class="btns">
            <a class="btn" href="/">Open Studio</a>
            <a class="btn" href="/api/usage?format=csv#{qs}">Download CSV</a>
            <a class="btn primary" href="javascript:location.reload()">Refresh</a>
          </div>
        </div>

        <div class="cards">
          <div class="card">
            <div class="label">Today's Spend (Your Key)</div>
            <div class="val accent">$#{format('%.4f', b[:dailySpentUsd])}</div>
            <div class="small">&#8377;#{format('%.2f', t[:dailyServerKeyCostInr])} &bull; Cap: #{b[:dailyCapUsd].positive? ? "$#{format('%.2f', b[:dailyCapUsd])}/day" : 'Off'}</div>
            <div class="bar-bg"><div class="bar-fill"></div></div>
          </div>
          <div class="card">
            <div class="label">Total Spend (Your Key)</div>
            <div class="val">$#{format('%.4f', t[:serverKeyCostUsd])}</div>
            <div class="small">&#8377;#{format('%.2f', t[:serverKeyCostInr])} &bull; Total Cap: #{b[:totalCapUsd].positive? ? "$#{format('%.2f', b[:totalCapUsd])}" : 'Off'}</div>
          </div>
          <div class="card">
            <div class="label">Total API Calls</div>
            <div class="val">#{t[:totalCalls]}</div>
            <div class="small">#{t[:serverKeyCalls]} on your key &bull; #{t[:failedCalls]} errors</div>
          </div>
          <div class="card">
            <div class="label">Total Tokens</div>
            <div class="val">#{t[:totalTokens]}</div>
            <div class="small">In #{t[:inputTokens]} &bull; Out #{t[:outputTokens]} (Img #{t[:imageOutputTokens]})</div>
          </div>
        </div>

        <h2>Breakdown by Model</h2>
        <div class="tbl-wrap"><table>
          <thead><tr><th>Model</th><th class="num">Calls</th><th class="num">Input</th><th class="num">Output</th><th class="num">Img Out</th><th class="num">Est. Cost</th></tr></thead>
          <tbody>#{model_rows}</tbody>
        </table></div>

        <h2>Daily Spend (IST)</h2>
        <div class="tbl-wrap"><table>
          <thead><tr><th>Date</th><th class="num">Calls</th><th class="num">Tokens</th><th class="num">Your Key Cost</th></tr></thead>
          <tbody>#{day_rows}</tbody>
        </table></div>

        <h2>Recent Calls (Latest 40)</h2>
        <div class="tbl-wrap"><table>
          <thead><tr><th>UTC Time</th><th>Action</th><th>Model</th><th>Key</th><th class="num">In / Out</th><th class="num">Cost</th><th>Status</th></tr></thead>
          <tbody>#{recent_rows}</tbody>
        </table></div>
      </div>
    </body>
    </html>
  HTML
end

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
  daily_usd, total_usd = compute_server_key_spend

  json_response(res, 200, {
    apiReady: true,
    cliAvailable: true,
    mode: 'rest-api',
    endpoint: GEMINI_INTERACTIONS_URL,
    authenticated: !api_key.nil?,
    authSource: auth_source,
    budget: {
      dailySpentUsd: daily_usd,
      dailyCapUsd: MAX_DAILY_COST_USD,
      remainingDailyUsd: MAX_DAILY_COST_USD.positive? ? [MAX_DAILY_COST_USD - daily_usd, 0.0].max.round(6) : nil,
      totalSpentUsd: total_usd,
      totalCapUsd: MAX_TOTAL_COST_USD,
      webhookConfigured: !USAGE_WEBHOOK_URL.empty?
    }
  })
end

# ------------------------------------------------------------------------------
# GET /api/usage  (Server-side token & cost report — JSON or CSV)
# ------------------------------------------------------------------------------
server.mount_proc '/api/usage' do |req, res|
  next if handle_options?(req, res)
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'GET'

  unless authorized_admin?(req)
    next json_response(res, 401, { error: 'Unauthorized. Provide ?token=<ADMIN_TOKEN> or X-Admin-Token header.' })
  end

  if req.query['format'].to_s.downcase == 'csv'
    res.status = 200
    res['Content-Type'] = 'text/csv; charset=utf-8'
    res['Content-Disposition'] = "attachment; filename=\"framecraft-usage-#{current_ist_date}.csv\""
    res['Access-Control-Allow-Origin'] = '*'
    res.body = render_usage_csv
  else
    json_response(res, 200, build_usage_summary)
  end
end

# ------------------------------------------------------------------------------
# GET /usage  (Mobile-friendly HTML Usage & Cost Dashboard)
# ------------------------------------------------------------------------------
server.mount_proc '/usage' do |req, res|
  next if handle_options?(req, res)

  unless authorized_admin?(req)
    res.status = 401
    res['Content-Type'] = 'text/plain; charset=utf-8'
    res.body = 'Unauthorized. Append ?token=<ADMIN_TOKEN> to view usage.'
    next
  end

  res.status = 200
  res['Content-Type'] = 'text/html; charset=utf-8'
  res.body = render_usage_html(build_usage_summary, req.query['token'].to_s)
end

# ------------------------------------------------------------------------------
# POST /api/expand  (Expand vague scene idea via Gemini REST API)
# ------------------------------------------------------------------------------
server.mount_proc '/api/expand' do |req, res|
  next if handle_options?(req, res)
  next json_response(res, 405, { error: 'Method not allowed' }) unless req.request_method == 'POST'

  api_key, auth_source = resolve_api_key(req)
  unless api_key
    next json_response(res, 401, {
      error: 'No Gemini API key configured. Paste your API key in Gemini API Settings or set GEMINI_API_KEY on the server.'
    })
  end

  budget_err = check_budget_error(auth_source)
  next json_response(res, 429, { error: budget_err }) if budget_err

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
  if err_msg
    record_server_usage(action: "expand(#{frame_count}f)", model: text_model, auth_source: auth_source, usage: nil, ok: false, error: err_msg)
    next json_response(res, status_code, { error: err_msg, model: text_model })
  end

  usage = extract_usage(interaction, text_model, is_image_request: false)
  raw_text = extract_text_from_interaction(interaction)

  begin
    parsed = extract_json_object(raw_text)
    record_server_usage(action: "expand(#{frame_count}f)", model: text_model, auth_source: auth_source, usage: usage, ok: true)
    parsed['model'] = text_model
    parsed['usage'] = usage
    json_response(res, 200, parsed)
  rescue JSON::ParserError => e
    record_server_usage(action: "expand(#{frame_count}f)", model: text_model, auth_source: auth_source, usage: usage, ok: false, error: e.message)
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

  api_key, auth_source = resolve_api_key(req)
  unless api_key
    next json_response(res, 401, {
      error: 'No Gemini API key configured. Paste your API key in Gemini API Settings or set GEMINI_API_KEY on the server.'
    })
  end

  budget_err = check_budget_error(auth_source)
  next json_response(res, 429, { error: budget_err }) if budget_err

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
  if err_msg
    record_server_usage(action: 'explain-frame', model: text_model, auth_source: auth_source, usage: nil, ok: false, error: err_msg)
    next json_response(res, status_code, { error: err_msg, model: text_model })
  end

  usage = extract_usage(interaction, text_model, is_image_request: false)
  explanation = extract_text_from_interaction(interaction).strip
  if explanation.empty?
    record_server_usage(action: 'explain-frame', model: text_model, auth_source: auth_source, usage: usage, ok: false, error: 'Empty explanation')
    next json_response(res, 502, {
      error: 'Gemini returned an empty explanation.',
      model: text_model,
      usage: usage
    })
  end

  record_server_usage(action: 'explain-frame', model: text_model, auth_source: auth_source, usage: usage, ok: true)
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

  api_key, auth_source = resolve_api_key(req)
  unless api_key
    next json_response(res, 401, {
      error: 'No Gemini API key configured. Paste your API key in Gemini API Settings or set GEMINI_API_KEY on the server.'
    })
  end

  budget_err = check_budget_error(auth_source)
  next json_response(res, 429, { error: budget_err }) if budget_err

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
  if err_msg
    record_server_usage(action: 'generate-image', model: model, auth_source: auth_source, usage: nil, ok: false, error: err_msg)
    next json_response(res, status_code, { error: err_msg, model: model })
  end

  usage = extract_usage(interaction, model, is_image_request: true)
  image_hash = extract_image_from_interaction(interaction)
  unless image_hash
    text_fallback = extract_text_from_interaction(interaction).strip
    detail = text_fallback.empty? ? 'No image returned by Gemini API.' : "Gemini returned text instead of an image: #{text_fallback[0, 300]}"
    record_server_usage(action: 'generate-image', model: model, auth_source: auth_source, usage: usage, ok: false, error: detail)
    next json_response(res, 502, {
      error: detail,
      model: model,
      usage: usage
    })
  end

  record_server_usage(action: 'generate-image', model: model, auth_source: auth_source, usage: usage, ok: true)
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

  api_key, auth_source = resolve_api_key(req)
  unless api_key
    next json_response(res, 401, {
      error: 'No Gemini API key configured. Paste your API key in Gemini API Settings or set GEMINI_API_KEY on the server.'
    })
  end

  budget_err = check_budget_error(auth_source)
  next json_response(res, 429, { error: budget_err }) if budget_err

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
  if err_msg
    record_server_usage(action: 'generate-character', model: model, auth_source: auth_source, usage: nil, ok: false, error: err_msg)
    next json_response(res, status_code, { error: err_msg, model: model })
  end

  usage = extract_usage(interaction, model, is_image_request: true)
  image_hash = extract_image_from_interaction(interaction)
  unless image_hash
    record_server_usage(action: 'generate-character', model: model, auth_source: auth_source, usage: usage, ok: false, error: 'No character image returned')
    next json_response(res, 502, {
      error: 'Character reference image was not returned by Gemini API.',
      model: model,
      usage: usage
    })
  end

  record_server_usage(action: 'generate-character', model: model, auth_source: auth_source, usage: usage, ok: true)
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
puts "Usage Dashboard: /usage | Daily Cap: $#{format('%.2f', MAX_DAILY_COST_USD)} | Total Cap: $#{format('%.2f', MAX_TOTAL_COST_USD)} | Sheet Webhook: #{USAGE_WEBHOOK_URL.empty? ? 'not set' : 'configured'}"
server.start
