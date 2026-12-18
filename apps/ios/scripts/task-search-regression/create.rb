require 'xcodeproj'
r=ARGV[0]; p=Xcodeproj::Project.new("#{r}/Search.xcodeproj")
a=p.new_target(:application,'Search',:ios,'15.0'); t=p.new_target(:ui_test_bundle,'SearchUITests',:ios,'15.0');t.add_dependency(a)
Dir.glob("#{r}/*.swift").each { |f| (f.end_with?('SearchUITests.swift') ? t : a).source_build_phase.add_file_reference(p.main_group.new_file(File.basename(f))) }
['Assets.xcassets','zh-Hans.lproj','en.lproj'].each { |f| a.resources_build_phase.add_file_reference(p.main_group.new_file(f)) }
[a,t].each do |target|
 target.build_configurations.each do |c|
  c.build_settings['PRODUCT_BUNDLE_IDENTIFIER']="local.review.#{target.name}"
  c.build_settings['GENERATE_INFOPLIST_FILE']='YES'
  c.build_settings['SWIFT_VERSION']='5.0'
  c.build_settings['CODE_SIGNING_ALLOWED']='NO'
  c.build_settings['INFOPLIST_KEY_UILaunchScreen_Generation']='YES'
  c.build_settings['TEST_TARGET_NAME']=a.name if target==t
 end
end
p.save;s=Xcodeproj::XCScheme.new;s.add_build_target(a);s.set_launch_target(a);s.add_test_target(t);s.save_as(p.path,'Search',true)
