#!/usr/bin/env ruby

require "fileutils"
require "json"

root = File.expand_path("..", __dir__)
vendor_root = File.join(root, "vendor", "tabler-icons")
manifest = JSON.parse(File.read(File.join(vendor_root, "manifest.json")))
output_root = File.join(root, "LobsterAI", "Assets.xcassets", "TablerIcons")

# Preserve hand-authored imagesets (for example points-stack) outside the vendor manifest.
FileUtils.mkdir_p(output_root)

File.write(
  File.join(output_root, "Contents.json"),
  JSON.pretty_generate("info" => { "author" => "xcode", "version" => 1 }) + "\n"
)

manifest.fetch("icons").sort.each do |semantic_name, definition|
  style = definition.fetch("style")
  upstream_name = definition.fetch("name")
  source = File.join(vendor_root, "icons", style, "#{upstream_name}.svg")
  abort("Missing Tabler source: #{source}") unless File.file?(source)

  asset_name = "tabler-#{semantic_name}"
  imageset = File.join(output_root, "#{asset_name}.imageset")
  FileUtils.mkdir_p(imageset)

  svg = File.read(source).gsub("currentColor", "#000000")
  if definition.key?("strokeWidth")
    svg = svg.sub(/stroke-width="[^"]+"/, "stroke-width=\"#{definition.fetch("strokeWidth")}\"")
  end
  File.write(File.join(imageset, "#{asset_name}.svg"), svg)
  contents = {
    "images" => [
      { "filename" => "#{asset_name}.svg", "idiom" => "universal" }
    ],
    "info" => { "author" => "xcode", "version" => 1 },
    "properties" => {
      "preserves-vector-representation" => true,
      "template-rendering-intent" => "template"
    }
  }
  File.write(File.join(imageset, "Contents.json"), JSON.pretty_generate(contents) + "\n")
end

puts "Generated #{manifest.fetch("icons").length} Tabler icon assets (v#{manifest.fetch("version")})."
