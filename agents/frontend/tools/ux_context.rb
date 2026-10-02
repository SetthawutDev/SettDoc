#!/usr/bin/env ruby
# frozen_string_literal: true

require "yaml"
require "optparse"
require "pathname"

ROOT = Pathname.new(__dir__).join("..", "..", "..").expand_path
DEFAULT_MAP = ROOT.join("agents", "frontend", "ux-source-map.yaml")

options = {
  map: DEFAULT_MAP.to_s,
  shared: false,
  secondary: false,
  validate: false,
  list: false
}

parser = OptionParser.new do |opts|
  opts.banner = "Usage: ux_context.rb [options] UI-04"

  opts.on("--map PATH", "Path to ux-source-map.yaml") { |v| options[:map] = v }
  opts.on("--shared", "Include run_context before the target surface") { options[:shared] = true }
  opts.on("--secondary", "Include mapped secondary clarification sections") { options[:secondary] = true }
  opts.on("--validate", "Validate all mapped files/headings, then exit") { options[:validate] = true }
  opts.on("--list", "List mapped UI IDs/names, then exit") { options[:list] = true }
  opts.on("-h", "--help", "Show help") do
    puts opts
    exit 0
  end
end

parser.parse!

map_path = Pathname.new(options[:map]).expand_path
abort("source map not found: #{map_path}") unless map_path.file?

data = YAML.safe_load(File.read(map_path), aliases: false)
abort("invalid source map: expected mapping") unless data.is_a?(Hash)

doc_root = Pathname.new(data.fetch("documentation_root")).expand_path
sources = data.fetch("sources")
surfaces = data.fetch("surfaces")

def source_path(doc_root, sources, source_key)
  entry = sources.fetch(source_key)
  doc_root.join(entry.fetch("file"))
end

def heading_level(line)
  m = line.match(/\A(#+)\s+/)
  m ? m[1].length : nil
end

def extract_section(file_path, exact_heading)
  lines = File.readlines(file_path, chomp: true)
  start = lines.index(exact_heading)
  abort("missing heading #{exact_heading.inspect} in #{file_path}") unless start

  level = heading_level(lines[start])
  abort("mapped text is not a Markdown heading: #{exact_heading.inspect}") unless level

  finish = lines.length
  ((start + 1)...lines.length).each do |i|
    next_level = heading_level(lines[i])
    if next_level && next_level <= level
      finish = i
      break
    end
  end

  lines[start...finish].join("\n").rstrip
end

def validate_entry!(doc_root, sources, entry)
  source_key = entry.fetch("source")
  path = source_path(doc_root, sources, source_key)
  abort("mapped source file missing: #{path}") unless path.file?

  entry.fetch("headings").each do |heading|
    extract_section(path, heading)
  end
end

def validate_all!(data, doc_root, sources, surfaces)
  sources.each do |key, entry|
    path = doc_root.join(entry.fetch("file"))
    abort("source #{key} missing: #{path}") unless path.file?
  end

  run_context = data.fetch("run_context", {})
  run_context.fetch("sources", []).each do |entry|
    validate_entry!(doc_root, sources, entry)
  end

  seen = {}
  surfaces.each do |surface|
    id = surface.fetch("id")
    abort("duplicate UI id: #{id}") if seen[id]
    seen[id] = true

    surface.fetch("primary_sources").each_value do |entry|
      validate_entry!(doc_root, sources, entry)
    end

    surface.fetch("secondary_clarifications", []).each do |entry|
      validate_entry!(doc_root, sources, entry)
    end
  end

  puts "VALID"
  puts "documentation_root=#{doc_root}"
  puts "sources=#{sources.length}"
  puts "surfaces=#{surfaces.length}"
end

if options[:validate]
  validate_all!(data, doc_root, sources, surfaces)
  exit 0
end

if options[:list]
  surfaces.each do |surface|
    puts "#{surface.fetch('id')}\t#{surface.fetch('name')}\t#{surface.fetch('type', '')}"
  end
  exit 0
end

ui_id = ARGV.shift
abort(parser.to_s) unless ui_id

surface = surfaces.find { |s| s.fetch("id") == ui_id }
abort("unknown UI id: #{ui_id}") unless surface

def emit_entry(doc_root, sources, entry)
  source_key = entry.fetch("source")
  path = source_path(doc_root, sources, source_key)

  puts "SOURCE: #{source_key}"
  puts "FILE: #{path}"

  entry.fetch("headings").each do |heading|
    puts
    puts extract_section(path, heading)
  end
end

if options[:shared]
  puts "=== SHARED RUN CONTEXT ==="
  data.fetch("run_context", {}).fetch("sources", []).each do |entry|
    puts
    emit_entry(doc_root, sources, entry)
  end
  puts
end

puts "=== TARGET SURFACE ==="
puts "UI: #{surface.fetch('id')} — #{surface.fetch('name')}"
puts "TYPE: #{surface.fetch('type', '')}"

surface.fetch("primary_sources").each do |label, entry|
  puts
  puts "--- #{label} ---"
  emit_entry(doc_root, sources, entry)
end

if options[:secondary]
  secondary = surface.fetch("secondary_clarifications", [])
  unless secondary.empty?
    puts
    puts "=== SECONDARY CLARIFICATIONS ==="
    secondary.each do |entry|
      puts
      emit_entry(doc_root, sources, entry)
      note = entry["routing_note"]
      puts "ROUTING NOTE: #{note}" if note
    end
  end
end
