#!/usr/bin/env ruby
# frozen_string_literal: true

# Expose the repository-level command expected by the frontend implementation
# workflow while keeping the retained analyzer and approved raw source together.
package_root = File.expand_path("docnest-stitch-reference-package", __dir__)
default_bundle = File.join(
  package_root,
  "views",
  "stitch-approved",
  "raw",
  "stitch-all-screens.html"
)

unless ARGV.include?("--bundle")
  ARGV.unshift("--bundle", default_bundle)
end

load File.join(package_root, "tools", "stitch_reference.rb")
