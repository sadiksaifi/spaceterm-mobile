Pod::Spec.new do |s|
  s.name           = 'EdgeSwipe'
  s.version        = '0.0.0'
  s.summary        = 'A swipe right from the left edge, over a screen whose pop it holds open'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'SpaceTerm'
  s.homepage       = 'https://github.com/sadiksaifi/spaceterm-mobile'
  s.platforms      = { :ios => '26.0' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  add_dependency(s, "RNScreens")

  s.source_files = '*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
end
