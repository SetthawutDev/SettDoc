#!/usr/bin/env ruby
# frozen_string_literal: true

require "yaml"
require "digest"
require "optparse"
require "fileutils"
require "cgi"

require "pathname"

DEFAULT_BUNDLE = "views/stitch-approved/raw/stitch-all-screens.html"
DEFAULT_SOURCE_MAP = "agents/frontend/ux-source-map.yaml"
DEFAULT_OUTPUT = "views/stitch-approved"

INTERNAL_TERMS = [
  /\bdaemon\b/i,
  /\blocalhost\b/i,
  /\bsocket\b/i,
  /\bpid\b/i,
  /\bipc\b/i,
  /\bpreload\b/i,
  /\bworker\b/i,
  /\bwebhook\b/i,
  /\bdiagnostic(?:s)?\b/i,
  /\bmanifest\b/i,
  /\bhash(?:es)?\b/i,
  /\bAPFS\b/i,
  /\bAPI\b/i,
  /\bengine\b/i
].freeze

COMPONENT_PATTERNS = {
  "AppShell" => [
    /traffic-dot/i,
    /Traffic Light Controls/i,
    /Desktop App Window Container/i,
    /Root Application Window/i
  ],
  "Toolbar" => [
    /<header\b/i,
    /toolbar/i
  ],
  "StatusBadge" => [
    /badge-status/i,
    /rounded-full/i
  ],
  "StatusStrip" => [
    /Status Strip/i,
    /status bar/i
  ],
  "PathRow" => [
    /Local Mirror/i,
    /Local Storage Destination/i,
    /Copy Path/i,
    /Copy path/i
  ],
  "FileTree" => [
    /Local Mirror Hierarchy/i,
    /account_tree/i,
    /Reveal in Finder/i
  ],
  "ProgressBlock" => [
    /progress/i,
    /Discovering pages/i
  ],
  "DialogShell" => [
    /aria-labelledby=/i,
    /Modal/i,
    /Dialog/i,
    /backdrop-blur/i
  ],
  "OptionCard" => [
    /type="radio"/i
  ],
  "SettingsGroup" => [
    /Settings/i,
    /settings group/i
  ],
  "WarningCallout" => [
    /warning/i,
    /error-container/i
  ],
  "MenuBar" => [
    /menu-item/i,
    /Menu Bar/i
  ],
  "SplitButton" => [
    /arrow_drop_down/i
  ]
}.freeze

def strip_tags(html)
  text = html.gsub(/<script\b.*?<\/script>/mi, " ")
             .gsub(/<style\b.*?<\/style>/mi, " ")
             .gsub(/<[^>]+>/m, " ")
  CGI.unescapeHTML(text).gsub(/\s+/, " ").strip
end

def clean_text(s)
  CGI.unescapeHTML(s.to_s).gsub(/<[^>]+>/m, " ").gsub(/\s+/, " ").strip
end

def normalized(s)
  s.to_s.downcase.gsub(/[^a-z0-9]+/, " ").strip
end

def slugify(name)
  name.to_s.gsub(/[^A-Za-z0-9]+/, "-").gsub(/\A-+|-+\z/, "")
end

def line_number(text, index)
  text[0...index].count("\n") + 1
end

def load_surface_map(path)
  return [] unless File.file?(path)

  data = YAML.safe_load(File.read(path), aliases: false)
  surfaces = data.is_a?(Hash) ? data["surfaces"] : nil
  return [] unless surfaces.is_a?(Array)

  surfaces.map do |s|
    {
      "id" => s.fetch("id"),
      "name" => s.fetch("name"),
      "type" => s["type"]
    }
  end
end

def split_documents(raw)
  starts = []
  raw.to_enum(:scan, /<!DOCTYPE html>/i).each { starts << Regexp.last_match.begin(0) }

  starts.map.with_index do |start_idx, i|
    end_idx = i + 1 < starts.length ? starts[i + 1] : raw.length
    body = raw[start_idx...end_idx]

    prefix_start = [0, start_idx - 250].max
    prefix = raw[prefix_start...start_idx]
    marker = prefix.scan(/<!--\s*(.*?)\s*-->/m).last&.first&.strip

    {
      "html" => body.rstrip + "\n",
      "marker" => marker,
      "start_index" => start_idx,
      "end_index" => end_idx
    }
  end
end

def title_of(html)
  m = html.match(/<title[^>]*>(.*?)<\/title>/mi)
  m ? clean_text(m[1]) : nil
end

def map_document(doc, surfaces)
  title = title_of(doc["html"])
  marker = doc["marker"]

  title_id = title&.match(/\bUI-\d{2}\b/i)&.[](0)&.upcase
  marker_id = marker&.match(/\bUI-\d{2}\b/i)&.[](0)&.upcase

  ids = surfaces.map { |s| s["id"] }

  chosen_id = nil
  source = nil

  if title_id && ids.include?(title_id)
    chosen_id = title_id
    source = "title_id"
  elsif title
    title_norm = normalized(title)
    by_name = surfaces.find { |s| title_norm.include?(normalized(s["name"])) }
    if by_name
      chosen_id = by_name["id"]
      source = "title_name"
    end
  end

  if chosen_id.nil? && marker_id && ids.include?(marker_id)
    chosen_id = marker_id
    source = "marker_id"
  end

  # Fallback when no source map is available: prefer title ID, then marker ID.
  if surfaces.empty?
    chosen_id ||= title_id || marker_id
    source ||= title_id ? "title_id" : (marker_id ? "marker_id" : nil)
  end

  surface = surfaces.find { |s| s["id"] == chosen_id }

  warnings = []
  if marker_id && chosen_id && marker_id != chosen_id
    if title_id
      warnings << "marker/title ID mismatch: marker=#{marker_id}, title=#{title_id}; #{chosen_id} selected"
    else
      warnings << "raw marker ID mismatch: marker=#{marker_id}, mapped=#{chosen_id}; mapped surface selected"
    end
  end
  if marker && marker !~ /\bUI-\d{2}\b/i && surface
    warnings << "non-UI raw marker: #{marker.inspect}"
  end
  warnings << "could not map document to a canonical UI surface" unless chosen_id

  {
    "id" => chosen_id,
    "name" => surface ? surface["name"] : nil,
    "type" => surface ? surface["type"] : nil,
    "title" => title,
    "raw_marker" => marker,
    "mapping_source" => source,
    "warnings" => warnings
  }
end

def extract_buttons(html)
  html.scan(/<button\b[^>]*>(.*?)<\/button>/mi)
      .map { |m| clean_text(m[0]) }
      .reject(&:empty?)
      .uniq
end

def extract_labels(html)
  html.scan(/<label\b[^>]*>(.*?)<\/label>/mi)
      .map { |m| clean_text(m[0]) }
      .reject(&:empty?)
      .uniq
end

def extract_headings(html)
  html.scan(/<h[1-4]\b[^>]*>(.*?)<\/h[1-4]>/mi)
      .map { |m| clean_text(m[0]) }
      .reject(&:empty?)
      .uniq
end

def extract_inputs(html)
  html.scan(/<input\b([^>]*)>/mi).map do |m|
    attrs = m[0]
    {
      "type" => attrs[/\btype=["']([^"']+)["']/i, 1] || "text",
      "id" => attrs[/\bid=["']([^"']+)["']/i, 1],
      "name" => attrs[/\bname=["']([^"']+)["']/i, 1],
      "placeholder" => attrs[/\bplaceholder=["']([^"']+)["']/i, 1],
      "readonly" => !!(attrs =~ /\breadonly\b/i),
      "checked" => !!(attrs =~ /\bchecked\b/i)
    }.compact
  end
end

def extract_external_dependencies(html)
  deps = []
  html.scan(/<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+)["']/mi).each do |m|
    url = CGI.unescapeHTML(m[0])
    deps << url if url =~ %r{\Ahttps?://}i
  end
  deps.uniq
end

def extract_image_refs(html)
  refs = []
  html.scan(/<img\b[^>]*src=["']([^"']+)["']/mi).each { |m| refs << m[0] }
  html.scan(/background-image\s*:\s*url\(([^)]+)\)/mi).each { |m| refs << m[0].gsub(/["']/, "") }
  refs.uniq
end

def internal_hits(html)
  text = strip_tags(html)
  INTERNAL_TERMS.map do |pattern|
    matches = text.scan(pattern)
    next if matches.empty?

    {
      "term" => pattern.source.gsub("\\b", "").gsub("(?:s)?", ""),
      "count" => matches.length
    }
  end.compact
end

def detected_components(html)
  COMPONENT_PATTERNS.each_with_object([]) do |(name, patterns), arr|
    score = patterns.count { |p| html.match?(p) }
    arr << {"name" => name, "score" => score} if score > 0
  end.sort_by { |x| [-x["score"], x["name"]] }
end

def structure_summary(html)
  {
    "buttons" => extract_buttons(html),
    "labels" => extract_labels(html),
    "headings" => extract_headings(html),
    "inputs" => extract_inputs(html),
    "components" => detected_components(html),
    "has_inline_script_interactions" => !!(html =~ /addEventListener|onclick=/i),
    "external_dependencies" => extract_external_dependencies(html),
    "image_references" => extract_image_refs(html)
  }
end

def canonical_filename(id, name)
  "#{id}-#{slugify(name || 'Surface')}.html"
end

def build_manifest(raw, docs, surfaces)
  mapped = docs.map do |doc|
    info = map_document(doc, surfaces)
    start_line = line_number(raw, doc["start_index"])
    end_line = line_number(raw, doc["end_index"] - 1)
    summary = structure_summary(doc["html"])

    info.merge(
      "source_start_line" => start_line,
      "source_end_line" => end_line,
      "sha256" => Digest::SHA256.hexdigest(doc["html"]),
      "reference_file" => info["id"] ? "screens/#{canonical_filename(info['id'], info['name'])}" : nil,
      "image_access_required" => !summary["image_references"].empty?,
      "image_reference_count" => summary["image_references"].length,
      "has_inline_script_interactions" => summary["has_inline_script_interactions"],
      "internal_term_hits" => internal_hits(doc["html"])
    )
  end

  {
    "schema_version" => 1,
    "authority_note" => "Approved Stitch HTML is a visual/composition reference only. UI Specification and User Flow remain behavior authority. DESIGN.md remains shared visual/interaction authority.",
    "image_policy" => "Codex implementation should not access screenshots/images. Use normalized local HTML references. If a future export contains image references, treat them as blocked unless the owner explicitly authorizes image use.",
    "documents" => mapped
  }
end

def write_split(output_root, docs, surfaces)
  screens_dir = File.join(output_root, "screens")
  FileUtils.mkdir_p(screens_dir)

  docs.each do |doc|
    info = map_document(doc, surfaces)
    next unless info["id"]

    filename = canonical_filename(info["id"], info["name"])
    canonical = "<!-- #{info['id']} — #{info['name']} | normalized approved Stitch reference -->\n"
    File.write(File.join(screens_dir, filename), canonical + doc["html"])
  end
end

def build_component_inventory(docs, surfaces)
  per_screen = docs.map do |doc|
    info = map_document(doc, surfaces)
    next unless info["id"]

    {
      "id" => info["id"],
      "name" => info["name"],
      "components" => detected_components(doc["html"]).map { |c| c["name"] }
    }
  end.compact

  all = per_screen.flat_map { |s| s["components"].map { |c| [c, s["id"]] } }
  grouped = all.group_by(&:first).transform_values { |pairs| pairs.map(&:last).uniq.sort }

  {
    "schema_version" => 1,
    "status" => "candidate_component_inventory",
    "rule" => "Use this inventory to identify reuse opportunities. Do not treat detector names as mandatory production component names.",
    "components" => grouped.sort.to_h.transform_values { |ids| {"surfaces" => ids, "reuse_candidate" => ids.length > 1} },
    "per_surface" => per_screen
  }
end

def build_integration_inventory(docs, surfaces)
  screens = docs.map do |doc|
    info = map_document(doc, surfaces)
    next unless info["id"]

    summary = structure_summary(doc["html"])
    {
      "id" => info["id"],
      "name" => info["name"],
      "visible_controls" => summary["buttons"],
      "form_labels" => summary["labels"],
      "form_inputs" => summary["inputs"],
      "prototype_script_present" => summary["has_inline_script_interactions"],
      "contract_status" => "not_defined",
      "integration_rule" => "These are UI-reference observations only. Derive actual service/IPC requirements from authoritative UX sources and Integration-owned shared contracts."
    }
  end.compact

  {
    "schema_version" => 1,
    "status" => "frontend_need_inventory_only",
    "screens" => screens
  }
end

def print_context(doc, surfaces)
  info = map_document(doc, surfaces)
  summary = structure_summary(doc["html"])

  puts "UI: #{info['id']} — #{info['name']}"
  puts "REFERENCE: screens/#{canonical_filename(info['id'], info['name'])}"
  puts "TITLE: #{info['title']}"
  puts
  puts "REFERENCE POLICY:"
  puts "- Visual/composition reference only."
  puts "- UI Specification and User Flow override behavioral/text conflicts."
  puts "- DESIGN.md controls shared production design grammar."
  puts "- Do not copy prototype backend behavior or inline demo JavaScript."
  puts "- Image access required: #{summary['image_references'].empty? ? 'no' : 'yes (blocked by default)'}"
  puts

  unless summary["headings"].empty?
    puts "HEADINGS:"
    summary["headings"].each { |x| puts "- #{x}" }
    puts
  end

  unless summary["components"].empty?
    puts "REUSE CANDIDATES:"
    summary["components"].each { |x| puts "- #{x['name']}" }
    puts
  end

  unless summary["buttons"].empty?
    puts "VISIBLE CONTROLS:"
    summary["buttons"].first(30).each { |x| puts "- #{x}" }
    puts
  end

  unless summary["labels"].empty?
    puts "FORM / FIELD LABELS:"
    summary["labels"].first(20).each { |x| puts "- #{x}" }
    puts
  end

  unless summary["inputs"].empty?
    puts "INPUT SHAPES:"
    summary["inputs"].each do |x|
      safe = x.reject { |k, _| k == "value" }
      puts "- #{safe.to_yaml.lines.drop(1).join.strip.gsub("\n", " ")}"
    end
    puts
  end

  hits = internal_hits(doc["html"])
  unless hits.empty?
    puts "DO-NOT-COPY INTERNAL/PROTOTYPE TERM HITS:"
    hits.each { |x| puts "- #{x['term']}: #{x['count']}" }
    puts
  end

  if summary["has_inline_script_interactions"]
    puts "PROTOTYPE JAVASCRIPT:"
    puts "- Inline interaction code exists. Treat it as demo behavior only; do not port it directly."
  end
end

options = {
  bundle: DEFAULT_BUNDLE,
  source_map: DEFAULT_SOURCE_MAP,
  output: DEFAULT_OUTPUT
}

parser = OptionParser.new do |opts|
  opts.banner = "Usage: stitch_reference.rb [options] <validate|split|analyze|all|context UI-XX>"
  opts.on("--bundle PATH", "Raw concatenated Stitch HTML export") { |v| options[:bundle] = v }
  opts.on("--source-map PATH", "ux-source-map.yaml") { |v| options[:source_map] = v }
  opts.on("--output PATH", "Output root") { |v| options[:output] = v }
  opts.on("-h", "--help") { puts opts; exit 0 }
end
parser.parse!

command = ARGV.shift || "validate"
target_ui = ARGV.shift

abort("bundle not found: #{options[:bundle]}") unless File.file?(options[:bundle])

raw = File.read(options[:bundle])
surfaces = load_surface_map(options[:source_map])
docs = split_documents(raw)
manifest = build_manifest(raw, docs, surfaces)

case command
when "validate"
  puts "documents=#{docs.length}"
  ids = manifest["documents"].map { |d| d["id"] }.compact
  puts "mapped_ids=#{ids.join(',')}"
  if !surfaces.empty?
    expected = surfaces.map { |s| s["id"] }
    missing = expected - ids
    duplicates = ids.group_by(&:itself).select { |_, v| v.length > 1 }.keys
    puts "missing=#{missing.empty? ? 'none' : missing.join(',')}"
    puts "duplicates=#{duplicates.empty? ? 'none' : duplicates.join(',')}"
  end

  manifest["documents"].each do |d|
    next if d["warnings"].empty?
    puts "#{d['id'] || 'UNMAPPED'} warnings:"
    d["warnings"].each { |w| puts "  - #{w}" }
  end

  image_count = manifest["documents"].sum { |d| d["image_reference_count"] }
  puts "image_references=#{image_count}"
  puts "VALID" if manifest["documents"].all? { |d| d["id"] } &&
                  (surfaces.empty? || (surfaces.map { |s| s["id"] } - ids).empty?)
when "split"
  write_split(options[:output], docs, surfaces)
  puts "wrote=#{File.join(options[:output], 'screens')}"
when "analyze"
  FileUtils.mkdir_p(options[:output])
  write_split(options[:output], docs, surfaces)
  File.write(File.join(options[:output], "reference-manifest.yaml"), manifest.to_yaml)
  File.write(File.join(options[:output], "component-inventory.yaml"), build_component_inventory(docs, surfaces).to_yaml)
  File.write(File.join(options[:output], "integration-inventory.yaml"), build_integration_inventory(docs, surfaces).to_yaml)
  puts "wrote analysis to #{options[:output]}"
when "all"
  FileUtils.mkdir_p(options[:output])
  write_split(options[:output], docs, surfaces)
  File.write(File.join(options[:output], "reference-manifest.yaml"), manifest.to_yaml)
  File.write(File.join(options[:output], "component-inventory.yaml"), build_component_inventory(docs, surfaces).to_yaml)
  File.write(File.join(options[:output], "integration-inventory.yaml"), build_integration_inventory(docs, surfaces).to_yaml)
  puts "documents=#{docs.length}"
  puts "output=#{options[:output]}"
  puts "image_references=#{manifest['documents'].sum { |d| d['image_reference_count'] }}"
when "context"
  abort("context requires UI ID, e.g. context UI-04") unless target_ui
  doc = docs.find { |d| map_document(d, surfaces)["id"] == target_ui.upcase }
  abort("surface not found: #{target_ui}") unless doc
  print_context(doc, surfaces)
else
  abort("unknown command: #{command}")
end
