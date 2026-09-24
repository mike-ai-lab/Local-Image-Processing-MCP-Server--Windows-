# su_doc_exporter.rb — Extension Loader
# Place this file in: SketchUp/Plugins/
# Place the su_doc_exporter/ folder alongside it.

require 'sketchup.rb'
require 'extensions.rb'

ext = SketchupExtension.new('DOC Exporter', 'su_doc_exporter/main.rb')
ext.description = 'Export DOC_ scenes to consultant-grade PDFs via Python assembler'
ext.version     = '1.2.0'
ext.creator     = 'Your Firm'
ext.copyright   = '2026'

Sketchup.register_extension(ext, true)
