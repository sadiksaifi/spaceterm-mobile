Pod::Spec.new do |s|
  s.name           = 'KeyRow'
  s.version        = '0.0.0'
  s.summary        = 'The key row over the system keyboard, and the view that takes what is typed'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'SpaceTerm'
  s.homepage       = 'https://github.com/sadiksaifi/spaceterm-mobile'
  s.platforms      = { :ios => '26.0' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'GlassLens'
  # The bytes each key sends, and the modifiers between keys, are libspaceterm's.
  s.dependency 'Libspaceterm'

  s.source_files = '*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
end
