# preview_dialog.rb v2.0.0
# Loads dialog.html, injects real SketchUp scene/style/thumbnail data,
# and wires JS callbacks back to Ruby export logic.

require 'sketchup'
require 'json'
require 'base64'
require 'fileutils'

module DocExporter
  module PreviewDialog

    def self.show
      model  = Sketchup.active_model
      scenes = collect_scenes(model)
      styles = collect_styles(model)

      if scenes.empty?
        UI.messagebox("No scenes found in this model.")
        return
      end

      DocExporter.log_info("Preview: generating thumbnails for #{scenes.length} scene(s)...")
      thumb_map = {}
      orig_page  = model.pages.selected_page
      orig_style = model.styles.selected_style
      begin
        scenes.each { |s| thumb_map[s[:name]] = generate_thumbnail(model, s[:name]) }
      ensure
        model.pages.selected_page  = orig_page  if orig_page
        model.styles.selected_style = orig_style if orig_style rescue nil
      end
      DocExporter.log_info("Thumbnails done.")

      html_path = File.join(DocExporter::PLUGIN_DIR, 'dialog.html')
      unless File.exist?(html_path)
        UI.messagebox("dialog.html not found at: #{html_path}")
        return
      end

      html = File.read(html_path, encoding: 'utf-8')

      # Inject real data — replace placeholder tokens
      html = html
        .gsub('__SCENES_JSON__', JSON.generate(scenes.map { |s|
          { name: s[:name], description: s[:description], selected: s[:selected], type: s[:type] }
        }))
        .gsub('__STYLES_JSON__', JSON.generate(styles))
        .gsub('__THUMBS_JSON__', JSON.generate(thumb_map))

      dlg = UI::HtmlDialog.new(
        dialog_title:    'DOC Exporter — Export Preview',
        preferences_key: 'doc_exporter_v3',
        width:           1100,
        height:          820,
        resizable:       true
      )

      dlg.set_html(html)

      dlg.add_action_callback('run_export') do |_, params|
        data = JSON.parse(params) rescue {}
        DocExporter.log_info("Export triggered from dialog: #{data.inspect}")
        dlg.close
        DocExporter.run_export_from_preview(data)
      end

      dlg.add_action_callback('cancel') do |_|
        dlg.close
      end

      dlg.show
    end

    # ── Scene collector ───────────────────────────────────────────────────────

    def self.collect_scenes(model)
      model.pages.map do |page|
        name = page.name
        type = if name =~ /ELEV/i then 'Elevation'
               elsif name =~ /SECT/i then 'Section'
               elsif name =~ /DETAIL/i then 'Detail'
               elsif name =~ /SITE/i then 'Site'
               else 'Plan'
               end
        {
          name:        name,
          description: page.description.to_s,
          selected:    name.start_with?('DOC_'),
          type:        type
        }
      end
    end

    # ── Style collector ───────────────────────────────────────────────────────

    def self.collect_styles(model)
      model.styles.map(&:name)
    end

    # ── Thumbnail (synchronous PNG → base64 data-URI) ─────────────────────────

    def self.generate_thumbnail(model, scene_name)
      page = model.pages.find { |p| p.name == scene_name }
      return '' unless page

      FileUtils.mkdir_p(DocExporter::EXPORT_DIR)
      tmp = File.join(DocExporter::EXPORT_DIR, "_thumb_#{scene_name.gsub(/\W/,'_')}.png")

      # Preserve everything before touching the model state
      orig_style = model.styles.selected_style

      begin
        model.pages.selected_page = page
        model.active_view.refresh
        model.active_view.write_image(
          filename: tmp, width: 1280, height: 904,
          antialias: true, transparent: false, compression: 0.8
        )
      rescue => e
        DocExporter.log_warn("Thumbnail failed (#{scene_name}): #{e.message}")
        return ''
      ensure
        # Always restore the style the user had — this is what was resetting the background
        begin
          model.styles.selected_style = orig_style if orig_style
        rescue; end
      end

      return '' unless File.exist?(tmp)
      b64 = Base64.strict_encode64(File.binread(tmp))
      File.delete(tmp) rescue nil
      "data:image/png;base64,#{b64}"
    end

  end
end
