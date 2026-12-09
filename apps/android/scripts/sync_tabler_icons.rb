#!/usr/bin/env ruby

require "fileutils"
require "json"
require "rexml/document"

root = File.expand_path("..", __dir__)
ios_vendor = File.expand_path("../ios/vendor/tabler-icons", root)
manifest_path = File.join(ios_vendor, "manifest.json")
abort("Missing iOS Tabler manifest: #{manifest_path}") unless File.file?(manifest_path)

manifest = JSON.parse(File.read(manifest_path))
output_root = File.join(root, "app", "src", "main", "res", "drawable")
notice_root = File.join(root, "third_party", "tabler-icons")
FileUtils.mkdir_p(output_root)
FileUtils.mkdir_p(notice_root)

FileUtils.cp(File.join(ios_vendor, "LICENSE"), File.join(notice_root, "LICENSE"))
File.write(File.join(notice_root, "manifest.json"), JSON.pretty_generate(manifest) + "\n")

manifest.fetch("icons").sort.each do |semantic_name, definition|
  source = File.join(
    ios_vendor, "icons", definition.fetch("style"), "#{definition.fetch("name")}.svg"
  )
  abort("Missing Tabler source: #{source}") unless File.file?(source)

  document = REXML::Document.new(File.read(source))
  svg = document.root
  filled = definition.fetch("style") == "filled"
  stroke_width = definition.fetch("strokeWidth", svg.attributes["stroke-width"] || "2")
  paths = svg.get_elements("path").reject do |path|
    path.attributes["stroke"] == "none" && path.attributes["fill"] == "none"
  end

  path_xml = paths.map do |path|
    data = path.attributes.fetch("d")
    if filled
      %(    <path\n        android:fillColor="#FF000000"\n        android:pathData="#{data}" />)
    else
      %(    <path\n        android:fillColor="#00000000"\n        android:pathData="#{data}"\n        android:strokeColor="#FF000000"\n        android:strokeLineCap="round"\n        android:strokeLineJoin="round"\n        android:strokeWidth="#{stroke_width}" />)
    end
  end.join("\n")

  resource_name = semantic_name == "share" ? "tabler_share_forward" : "tabler_#{semantic_name.tr('-', '_')}"
  vector = <<~XML
    <?xml version="1.0" encoding="utf-8"?>
    <!-- Generated from Tabler Icons #{manifest.fetch('version')}; do not edit manually. -->
    <vector xmlns:android="http://schemas.android.com/apk/res/android"
        android:width="24dp"
        android:height="24dp"
        android:viewportWidth="24"
        android:viewportHeight="24">
    #{path_xml}
    </vector>
  XML
  File.write(File.join(output_root, "#{resource_name}.xml"), vector)
end

puts "Generated #{manifest.fetch('icons').length} Android vectors from Tabler Icons #{manifest.fetch('version')}."
