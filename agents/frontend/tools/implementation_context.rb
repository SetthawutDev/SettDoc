#!/usr/bin/env ruby
# frozen_string_literal: true

require "optparse"
require "pathname"
require "yaml"

ROOT = Pathname.new(__dir__).join("..", "..", "..").expand_path
CATALOG = ROOT.join("agents", "frontend", "implementation-context.yaml")
SOURCE_MAP = ROOT.join("agents", "frontend", "ux-source-map.yaml")
STITCH_STATE = ROOT.join("agents", "frontend", "stitch-run-state.yaml")
RUN_STATE = ROOT.join("agents", "frontend", "implementation-run-state.yaml")
INTEGRATION = ROOT.join("agents", "frontend", "integration-requirements.yaml")
REFERENCE_MANIFEST = ROOT.join("views", "stitch-approved", "reference-manifest.yaml")

options = { validate: false, recovery_ux: false, secondary: false }
parser = OptionParser.new do |opts|
  opts.banner = "Usage: implementation_context.rb [--validate|--recovery-ux] UI-01"
  opts.on("--validate", "Validate compact context coverage and references") { options[:validate] = true }
  opts.on("--recovery-ux", "Recovery only: append full mapped UX excerpts") { options[:recovery_ux] = true }
  opts.on("--secondary", "With --recovery-ux, include mapped secondary clarification") { options[:secondary] = true }
  opts.on("-h", "--help", "Show help") { puts opts; exit 0 }
end
parser.parse!

def load_yaml(path)
  abort("missing context dependency: #{path}") unless path.file?

  YAML.safe_load(File.read(path), aliases: false)
end

catalog = load_yaml(CATALOG)
source_map = load_yaml(SOURCE_MAP)
stitch_state = load_yaml(STITCH_STATE)
run_state = load_yaml(RUN_STATE)
integration = load_yaml(INTEGRATION)
reference_manifest = load_yaml(REFERENCE_MANIFEST)

surfaces = catalog.fetch("surfaces")
mapped_surfaces = source_map.fetch("surfaces").each_with_object({}) do |surface, result|
  result[surface.fetch("id")] = surface
end
requirements = integration.fetch("requirements").each_with_object({}) do |requirement, result|
  result[requirement.fetch("id")] = requirement
end
references = reference_manifest.fetch("documents").each_with_object({}) do |document, result|
  result[document.fetch("id")] = document
end

def validate!(catalog, surfaces, mapped_surfaces, stitch_state, requirements, references)
  required_fields = %w[name type reference ux_rules visible actions states composition reuse integration prohibitions]
  visual_policy = catalog.fetch("visual_reference_policy")
  interaction_policy = catalog.fetch("interaction_policy")
  testing_policy = catalog.fetch("testing_policy")
  expected_ids = mapped_surfaces.keys.sort
  actual_ids = surfaces.keys.sort
  abort("compact context IDs differ from source map") unless actual_ids == expected_ids
  abort("normalized HTML read policy must be exactly one file") unless visual_policy.fetch("normalized_html_reads") == 1
  abort("normalized HTML scope must be current surface only") unless visual_policy.fetch("scope") == "current_surface_only"
  abort("normalized HTML must be a complete one-time read") unless visual_policy.fetch("read_mode") == "complete_file_once"
  abort("normalized HTML must be outside the renderer-source budget") unless visual_policy.fetch("renderer_source_budget") == "excluded"
  abort("interaction policy rules missing") if interaction_policy.fetch("rules").empty?
  abort("testing policy missing") if testing_policy.empty?

  surfaces.each do |id, surface|
    missing = required_fields.reject { |field| surface.key?(field) }
    abort("#{id} missing compact fields: #{missing.join(', ')}") unless missing.empty?
    abort("#{id} name mismatch") unless surface.fetch("name") == mapped_surfaces.fetch(id).fetch("name")
    abort("#{id} type mismatch") unless surface.fetch("type") == mapped_surfaces.fetch(id).fetch("type")
    abort("#{id} normalized reference missing") unless ROOT.join(surface.fetch("reference")).file?
    expected_reference = File.join("views", "stitch-approved", references.fetch(id).fetch("reference_file"))
    abort("#{id} normalized reference mismatch") unless surface.fetch("reference") == expected_reference
    abort("#{id} is not owner approved") unless stitch_state.dig("surfaces", id, "owner") == "approved"

    surface.fetch("integration").each do |requirement_id|
      abort("#{id} references unknown integration need #{requirement_id}") unless requirements.key?(requirement_id)
    end
  end

  puts "VALID"
  puts "surfaces=#{surfaces.length}"
  puts "normalized_html_reads=1_current_surface_file"
end

if options[:validate]
  validate!(catalog, surfaces, mapped_surfaces, stitch_state, requirements, references)
  exit 0
end

abort("--secondary requires --recovery-ux") if options[:secondary] && !options[:recovery_ux]

target = ARGV.shift

unless target&.match?(/\AUI-(?:0[1-9]|1[01])\z/i)
  warn parser.to_s
  exit 1
end

target = target.upcase
surface = surfaces.fetch(target) { abort("unknown UI id: #{target}") }
owner = stitch_state.dig("surfaces", target, "owner") || "unknown"
implementation = run_state.dig("implementations", target, "implementation") || "not_recorded"

puts "UI: #{target} — #{surface.fetch('name')}"
puts "TYPE: #{surface.fetch('type')}"
puts "OWNER: #{owner}"
puts "IMPLEMENTATION: #{implementation}"
puts "BEHAVIOR AUTHORITY: UI Structure > UI Specification > User Flow"
puts "SHARED SEMANTICS: DESIGN.md"
puts "VISUAL COMPOSITION: complete owner-approved normalized Stitch HTML"

puts
puts "NORMAL VISUAL REFERENCE: #{surface.fetch('reference')}"
puts "NORMALIZED HTML READS: 1 current-surface file"
puts "- Read the complete current-surface normalized HTML exactly once."
puts "- Do not read or preload future-surface HTML."
puts "- Do not read raw Stitch bundles or generated Stitch package/runtime artifacts."
puts "- This normalized HTML read does not count toward the renderer-source budget."

{
  "UX RULES" => "ux_rules",
  "VISIBLE INFORMATION" => "visible",
  "ACTIONS" => "actions",
  "IMPORTANT STATES" => "states",
  "COMPOSITION" => "composition",
  "REUSE" => "reuse"
}.each do |heading, field|
  puts
  puts "#{heading}:"
  surface.fetch(field).each { |item| puts "- #{item}" }
end

puts
puts "INTEGRATION:"
surface.fetch("integration").each do |requirement_id|
  requirement = requirements.fetch(requirement_id)
  puts "- #{requirement_id} [#{requirement.fetch('status')}]: #{requirement.fetch('need').gsub(/\s+/, ' ').strip}"
end
puts "- Keep View → feature/controller → renderer service; mocks are not shared contracts."

puts
puts "HARD PROHIBITIONS:"
catalog.fetch("shared_prohibitions").each { |item| puts "- #{item}" }
surface.fetch("prohibitions").each { |item| puts "- #{item}" }

puts
puts "INTERACTIVE-LOOKING CONTROLS:"
catalog.dig("interaction_policy", "rules").each { |item| puts "- #{item}" }

puts
puts "VERIFICATION POLICY:"
catalog.fetch("testing_policy").each { |item| puts "- #{item}" }

if options[:recovery_ux]
  command = ["ruby", "agents/frontend/tools/ux_context.rb"]
  command << "--secondary" if options[:secondary]
  command << target
  puts
  puts "=== RECOVERY UX EXCERPTS ==="
  success = system(*command, chdir: ROOT.to_s)
  exit 1 unless success
end
