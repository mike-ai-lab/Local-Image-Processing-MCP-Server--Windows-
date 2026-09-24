# su_doc_exporter/main.rb — Core plugin logic v1.5.0
# Load from SketchUp Ruby Console (no restart needed):
#   load 'C:/path/to/DrawingExporter/su_doc_exporter/main.rb'

require 'sketchup'
require 'json'
require 'fileutils'

module DocExporter

  # Re-load safe — silence constant warnings by removing before redefine
  [:VERSION, :EXPORT_DIR, :LOG_FILE, :EXPORT_SCALE,
   :PLUGIN_DIR, :SHEET_LANDSCAPE_PX].each do |c|
    remove_const(c) if const_defined?(c, false)
  end

  VERSION           = '1.5.0'
  # Keep all output inside the workspace repo folder
  PLUGIN_DIR        = File.expand_path(File.dirname(__FILE__))
  EXPORT_DIR        = File.expand_path(File.join(File.dirname(__FILE__), '..', 'exports'))
  LOG_FILE          = File.join(EXPORT_DIR, 'doc_exporter_debug.log')
  EXPORT_SCALE      = 4
  SHEET_LANDSCAPE_PX = {
    'A4' => [1123,  794],
    'A3' => [1587, 1123],
    'A2' => [2245, 1587],
    'A1' => [3179, 2245]
  }.freeze

  # ── Assembler path ────────────────────────────────────────────────────────

  def self.assembler_path
    v2 = File.join(PLUGIN_DIR, 'assemble_pdf_v2.py')
    v1 = File.join(PLUGIN_DIR, 'assemble_pdf.py')
    File.exist?(v2) ? v2 : v1
  end

  # ── Logging ───────────────────────────────────────────────────────────────

  def self.log(level, msg)
    FileUtils.mkdir_p(EXPORT_DIR)
    line = "[#{Time.now.strftime('%Y-%m-%d %H:%M:%S')}] [#{level.upcase}] #{msg}"
    puts line
    File.open(LOG_FILE, 'a') { |f| f.puts(line) }
  end

  def self.log_info(msg);  log('INFO',  msg); end
  def self.log_warn(msg);  log('WARN',  msg); end
  def self.log_error(msg); log('ERROR', msg); end

  # ── Python detection ──────────────────────────────────────────────────────

  def self.find_python
    # SketchUp's Ruby on Windows cannot use backticks or IO.popen for version checks
    # — both hang or return empty. Use File.exist? on known fixed paths instead.
    candidates = [
      'C:/Windows/py.exe',
      File.join(ENV.fetch('LOCALAPPDATA', ''), 'Programs/Python/Python313/python.exe'),
      File.join(ENV.fetch('LOCALAPPDATA', ''), 'Programs/Python/Python312/python.exe'),
      File.join(ENV.fetch('LOCALAPPDATA', ''), 'Programs/Python/Python311/python.exe'),
      File.join(ENV.fetch('LOCALAPPDATA', ''), 'Programs/Python/Python310/python.exe'),
      'C:/Python313/python.exe',
      'C:/Python312/python.exe',
      'C:/Python311/python.exe',
    ]
    candidates.each do |path|
      if File.exist?(path)
        log_info("Python found: #{path}")
        return path
      end
    end
    nil
  end

  # ── Helpers ───────────────────────────────────────────────────────────────

  def self.sheet_px(size)
    base = SHEET_LANDSCAPE_PX[size.upcase] || SHEET_LANDSCAPE_PX['A3']
    [base[0] * EXPORT_SCALE, base[1] * EXPORT_SCALE]
  end

  # ── Entry point — opens preview dialog ───────────────────────────────────

  def self.export_documentation_scenes
    load File.join(PLUGIN_DIR, 'preview_dialog.rb')
    PreviewDialog.show
  end

  # ── Called by preview dialog after user confirms settings ─────────────────

  def self.run_export_from_preview(params)
    model          = Sketchup.active_model
    project_name   = params['project']   || 'PROJECT'
    drawing_number = params['drawing_number'] || 'DR-001'
    scale_str      = params['scale']     || '1:100'
    sheet_size     = (params['sheet_size'] || 'A3').upcase
    orientation    = (params['orientation'] || 'landscape').downcase
    style_name     = params['style']     || ''
    scene_names    = params['scenes']    || []

    log_info("=== Export started v#{VERSION} ===")
    log_info("Project: #{project_name} | Sheet: #{sheet_size} | Scale: #{scale_str} | No: #{drawing_number}")
    log_info("Scenes: #{scene_names.join(', ')}")

    if scene_names.empty?
      UI.messagebox("No scenes selected."); return
    end

    python_cmd = find_python
    unless python_cmd
      msg = "Python not found.\nInstall Python 3.x: https://python.org"
      log_error(msg); UI.messagebox(msg); return
    end

    FileUtils.mkdir_p(EXPORT_DIR)

    orig_slide = nil
    begin
      orig_slide = model.options['PageOptions']['SlideTime']
      model.options['PageOptions']['SlideTime'] = 0
    rescue => e
      log_warn("Transition suppress failed: #{e.message}")
    end

    exported      = []
    export_errors = []
    orig_page     = model.pages.selected_page

    begin
      scene_names.each do |sname|
        page = model.pages.find { |p| p.name == sname }
        unless page
          log_warn("Scene not found: #{sname}"); next
        end

        log_info("Exporting: #{sname}")
        model.pages.selected_page = page
        model.active_view.refresh

        begin
          model.active_view.camera.perspective = false
        rescue => e
          log_warn("  Parallel projection failed: #{e.message}")
        end

        # Apply chosen style
        if !style_name.empty?
          style = model.styles[style_name]
          if style
            model.styles.selected_style = style
            log_info("  Style applied: #{style_name}")
          else
            log_warn("  Style '#{style_name}' not found — using current")
          end
        end

        px_w, px_h = sheet_px(sheet_size)
        px_w, px_h = px_h, px_w if orientation == 'portrait'

        safe_name = sname.gsub(/[^a-zA-Z0-9_\-]/, '_')
        filepath  = File.join(EXPORT_DIR, "#{safe_name}.png")

        log_info("  Writing #{px_w}x#{px_h}px -> #{filepath}")

        begin
          model.active_view.write_image(
            filename: filepath, width: px_w, height: px_h,
            antialias: true, transparent: false, compression: 0.9
          )
          exported << { 'scene' => sname, 'file' => filepath,
                        'description' => page.description.to_s }
          log_info("  OK")
        rescue => e
          log_error("  write_image failed: #{e.message}")
          export_errors << "#{sname}: #{e.message}"
        end
      end
    ensure
      model.pages.selected_page = orig_page if orig_page
      begin
        model.options['PageOptions']['SlideTime'] = orig_slide if orig_slide
      rescue; end
    end

    if exported.empty?
      msg = "All scene exports failed:\n#{export_errors.join("\n")}"
      log_error(msg); UI.messagebox(msg); return
    end

    manifest = {
      'project'        => project_name.gsub(/[^\w\s\-]/, '_'),
      'drawing_number' => drawing_number,
      'scale'          => scale_str,
      'sheet_size'     => sheet_size,
      'orientation'    => orientation,
      'date'           => Time.now.strftime('%d %b %Y'),
      'views'          => exported
    }

    manifest_path = File.join(EXPORT_DIR, 'manifest.json')
    File.write(manifest_path, JSON.pretty_generate(manifest))
    log_info("Manifest: #{manifest_path}")

    # Dep check once per session
    unless defined?(@@deps_verified)
      dep_ok = IO.popen([python_cmd, '-c', 'import reportlab, PIL; print("OK")'],
                        err: [:child, :out], &:read).strip rescue ''
      if dep_ok.include?('OK')
        @@deps_verified = true
      else
        log_warn("Installing deps...")
        IO.popen([python_cmd, '-m', 'pip', 'install', '--quiet', 'reportlab', 'Pillow'],
                 err: [:child, :out], &:read)
        @@deps_verified = true
      end
    end

    asm            = self.assembler_path
    silent_python  = python_cmd.sub(/py\.exe$/i, 'pythonw.exe')
    silent_python  = python_cmd unless File.exist?(silent_python)

    log_info("Assembler: #{asm}")
    output = IO.popen([silent_python, asm, manifest_path], err: [:child, :out], &:read) rescue nil

    unless output
      log_error("Failed to launch assembler")
      UI.messagebox("Assembler failed.\nSee log: #{LOG_FILE}"); return
    end

    log_info("Assembler output:\n#{output}")

    pdf = nil
    output.each_line { |l| pdf = $1.strip if l =~ /^PDF_OUTPUT:(.+)$/ }

    if pdf.nil? && File.exist?(LOG_FILE)
      File.readlines(LOG_FILE, encoding: 'utf-8').reverse_each do |l|
        pdf = $1.strip if l =~ /PDF_OUTPUT:(.+)$/; break if pdf
      end
    end

    if pdf && File.exist?(pdf)
      log_info("PDF: #{pdf}")
      UI.messagebox("Export complete!\n\nPDF: #{pdf}\nLog: #{LOG_FILE}")
      UI.openURL("file:///#{pdf.gsub('\\', '/')}")
    else
      log_error("PDF not produced.")
      UI.messagebox("Assembly failed.\nSee log: #{LOG_FILE}")
    end

    log_info("=== Export finished ===")
  end

end # module DocExporter

# ── Menu — registered once per SketchUp session ──────────────────────────────
unless defined?(DocExporter::MENU_REGISTERED)
  DocExporter::MENU_REGISTERED = true
  menu = UI.menu('Extensions').add_submenu('DOC Exporter')
  menu.add_item('Export Documentation PDF') { DocExporter.export_documentation_scenes }
  menu.add_item('Open Export Folder') {
    FileUtils.mkdir_p(DocExporter::EXPORT_DIR)
    UI.openURL("file:///#{DocExporter::EXPORT_DIR.gsub('\\', '/')}")
  }
  menu.add_item('Open Debug Log') {
    File.exist?(DocExporter::LOG_FILE) \
      ? UI.openURL("file:///#{DocExporter::LOG_FILE.gsub('\\', '/')}") \
      : UI.messagebox('No log yet. Run an export first.')
  }
  puts "[DOC Exporter] Menu registered (v#{DocExporter::VERSION})"
end

puts "[DOC Exporter] Loaded from: #{DocExporter::PLUGIN_DIR}"
puts "[DOC Exporter] Assembler:   #{DocExporter.assembler_path}"
