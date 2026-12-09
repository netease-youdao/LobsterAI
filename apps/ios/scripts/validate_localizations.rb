#!/usr/bin/env ruby

require "json"
require "open3"

ROOT = File.expand_path("..", __dir__)
ENGLISH = File.join(ROOT, "LobsterAI/en.lproj/Localizable.strings")
CHINESE = File.join(ROOT, "LobsterAI/zh-Hans.lproj/Localizable.strings")

def strings_table(path)
  output, status = Open3.capture2e("plutil", "-convert", "json", "-o", "-", path)
  abort "Unable to parse #{path}:\n#{output}" unless status.success?
  JSON.parse(output)
end

def swift_keys(pattern)
  Dir[File.join(ROOT, "LobsterAI/**/*.swift")].flat_map do |path|
    File.read(path).scan(pattern).flatten
  end.uniq.sort
end

def format_tokens(value)
  value.scan(/%(?:\d+\$)?(?:lld|ld|llu|lu|[0-9.+# -]*[diuoxXfFeEgGaAcsp@])/).sort
end

english = strings_table(ENGLISH)
chinese = strings_table(CHINESE)
english_keys = english.keys.sort
chinese_keys = chinese.keys.sort
semantic_keys = swift_keys(/L10n\.text\(\s*"((?:[^"\\]|\\.)*)"/)
source_keys = swift_keys(/L10n\.source\(\s*"((?:[^"\\]|\\.)*)"/)

errors = []
errors << "Missing from English: #{(chinese_keys - english_keys).join(', ')}" unless (chinese_keys - english_keys).empty?
errors << "Missing from Chinese: #{(english_keys - chinese_keys).join(', ')}" unless (english_keys - chinese_keys).empty?

missing_usages = (semantic_keys + source_keys).uniq - english_keys
errors << "Used by Swift but missing from resources: #{missing_usages.join(', ')}" unless missing_usages.empty?

format_mismatches = (english_keys & chinese_keys).select do |key|
  format_tokens(english.fetch(key)) != format_tokens(chinese.fetch(key))
end
errors << "Format placeholders differ: #{format_mismatches.join(', ')}" unless format_mismatches.empty?

# Runtime language switching does not reliably re-resolve SwiftUI's literal
# LocalizedStringKey values on iOS 13. Require visible literals to pass through L10n.
allowed_ui_literals = ["", "\\n", "·", "LobsterAI", "浙ICP备2023037206号-67A"]
raw_ui_literals = []
Dir[File.join(ROOT, "LobsterAI/**/*.swift")].each do |path|
  File.readlines(path).each_with_index do |line, index|
    line.scan(/(?:Text|Button|Toggle|TextField|SecureField|Label)\(\s*"((?:[^"\\]|\\.)*)"/) do |match|
      value = match.first
      next if allowed_ui_literals.include?(value) || value.start_with?("\\(")
      raw_ui_literals << "#{path.delete_prefix(ROOT + '/')}:#{index + 1} (#{value})"
    end
  end
end
errors << "Raw SwiftUI literals bypass L10n:\n#{raw_ui_literals.join("\n")}" unless raw_ui_literals.empty?

abort errors.join("\n") unless errors.empty?
puts "Localization validation passed (#{english_keys.count} keys per language)."
