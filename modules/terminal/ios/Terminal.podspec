Pod::Spec.new do |s|
  s.name           = 'Terminal'
  s.version        = '0.0.0'
  s.summary        = "A Pane's live terminal, drawn and typed into natively, and its snapshot"
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'SpaceTerm'
  s.homepage       = 'https://github.com/sadiksaifi/spaceterm-mobile'
  s.platforms      = { :ios => '26.0' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # The view that takes the keys, with the key row over the keyboard.
  s.dependency 'KeyRow'
  # The Pane's connection, its screens and what each key sends are libspaceterm's.
  s.dependency 'Libspaceterm'
  # A Pane's snapshot is a SwiftUI view among @expo/ui's.
  s.dependency 'ExpoUI'

  s.source_files = '*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
end
