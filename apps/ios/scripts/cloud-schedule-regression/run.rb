#!/usr/bin/env ruby
# Build a simulator-only copy so neither the app nor its normal targets have a mock login path.
require 'tmpdir'
require 'fileutils'
require 'pathname'
require 'xcodeproj'

device = ARGV.shift
abort 'Usage: bundle exec ruby scripts/cloud-schedule-regression/run.rb <simulator-uuid> [xcodebuild options]' unless
  device&.match?(/\A[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\z/i)
repo = Pathname.new(__dir__).join('../..').realpath
Dir.chdir(repo)
abort 'Run public pod install first' unless File.exist?('Pods/Manifest.lock') &&
  File.read('Pods/Manifest.lock').split("\n\n").first.lines.drop(1).map { |row| row.split[1] }.sort == %w[Down Toaster]

root = Pathname.new(Dir.mktmpdir('cloud-schedule-ui-'))
at_exit do
  Dir.chdir(repo)
  FileUtils.remove_entry_secure(root.to_s)
end
puts "Simulator test workspace: #{root}"
$stdout.flush
%w[LobsterAI LobsterAI.xcodeproj Pods Podfile.lock].each { |name| FileUtils.cp_r(name, root) }
%w[Config/App-Debug.xcconfig Config/App-Release.xcconfig Config/Shared.xcconfig
   LobsterAI.xcworkspace/contents.xcworkspacedata LobsterAI.xcworkspace/xcshareddata/swiftpm/Package.resolved].each do |path|
  FileUtils.mkdir_p((root + path).dirname)
  FileUtils.cp(path, root + path)
end

delegate = root + 'LobsterAI/AppDelegate.swift'
content = delegate.read
abort 'App root changed; review the test host' unless content.sub!('InstallationConsentRootView(languageStore: languageStore)', 'ScheduleUIHost()')
delegate.write(content)
support = File.read('LobsterAITests/RemoteTestSupport.swift')
stubs = support[/final class RemoteURLProtocolStub.*?(?=final class RemoteNetworkObserverStub)/m]
abort 'Review the shared test transport' unless stubs&.include?('final class RemoteAuthStub')
(root + 'TestTransport.swift').write("import Foundation\n" + stubs)

project = Xcodeproj::Project.open(root + 'LobsterAI.xcodeproj')
app = project.targets.find { |t| t.name == 'LobsterAI' }
test = project.new_target(:ui_test_bundle, 'ScheduleUITests', :ios, '15.0')
test.add_dependency(app)
[app, test].each do |target|
  target.build_configurations.each do |cfg|
    cfg.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = "com.example.schedule-regression.#{target.name}"
    cfg.build_settings['SUPPORTED_PLATFORMS'] = 'iphonesimulator'
    next if target == app
    cfg.build_settings['PRODUCT_NAME'] = '$(TARGET_NAME)'
    cfg.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
    cfg.build_settings['SWIFT_VERSION'] = '5.0'
    cfg.build_settings['TEST_TARGET_NAME'] = app.name
  end
end
%w[TestTransport.swift ScheduleUIHost.swift ScheduleUITests.swift].each do |file|
  FileUtils.cp(File.join(__dir__, file), root) unless file == 'TestTransport.swift'
  target = file == 'ScheduleUITests.swift' ? test : app
  target.add_file_references([project.main_group.new_file(file)])
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.set_launch_target(app)
scheme.add_test_target(test)
scheme.save_as(project.path, test.name, true)
Dir.chdir(root)
system 'xcodebuild', 'test', '-workspace', 'LobsterAI.xcworkspace', '-scheme', test.name,
       '-destination', "platform=iOS Simulator,id=#{device}", '-parallel-testing-enabled', 'NO',
       '-jobs', '2', '-skipPackageUpdates', *ARGV
exit($?.exitstatus || 1)
