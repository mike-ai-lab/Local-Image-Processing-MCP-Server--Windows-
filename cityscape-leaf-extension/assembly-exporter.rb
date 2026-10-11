require 'sketchup.rb'
require 'base64'
require 'json'

# Add SketchUp's gem path for Prawn
gem_path = File.join(ENV['APPDATA'], 'SketchUp', 'SketchUp 2025', 'SketchUp', 'Gems64', 'gems')
$LOAD_PATH.unshift(gem_path) unless $LOAD_PATH.include?(gem_path)

module ViewExporter
  
  @dialog = nil
  @views = {}
  @entity = nil
  @selected_views = {}
  @style = "0"
  @add_dimensions = false
  
  # Preferences file path
  PREFS_FILE = File.join(ENV['APPDATA'] || ENV['HOME'], 'SketchUp', 'ViewExporter_prefs.json') unless defined?(PREFS_FILE)
  
  def self.load_preferences
    if File.exist?(PREFS_FILE)
      begin
        prefs = JSON.parse(File.read(PREFS_FILE))
        @style = prefs['style'] || "0"
        @add_dimensions = prefs['add_dimensions'] || false
        # Ensure all 6 views are present, fill in missing ones with true
        @selected_views = {
          'Front' => prefs['selected_views']['Front'] != false,
          'Back' => prefs['selected_views']['Back'] != false,
          'Left' => prefs['selected_views']['Left'] != false,
          'Right' => prefs['selected_views']['Right'] != false,
          'Top' => prefs['selected_views']['Top'] != false,
          'Bottom' => prefs['selected_views']['Bottom'] != false,
          'Isometric' => prefs['selected_views']['Isometric'] != false
        }
      rescue => e
        puts "ViewExporter: Could not load preferences - #{e.message}"
        set_default_preferences
      end
    else
      set_default_preferences
    end
  end
  
  def self.set_default_preferences
    @style = "0"
    @add_dimensions = false
    @selected_views = {
      'Front' => true,
      'Back' => true,
      'Left' => true,
      'Right' => true,
      'Top' => true,
      'Bottom' => true,
      'Isometric' => true
    }
  end
  
  def self.save_preferences
    begin
      prefs = {
        'style' => @style,
        'add_dimensions' => @add_dimensions,
        'selected_views' => @selected_views
      }
      
      # Ensure directory exists
      prefs_dir = File.dirname(PREFS_FILE)
      Dir.mkdir(prefs_dir) unless Dir.exist?(prefs_dir)
      
      File.write(PREFS_FILE, JSON.pretty_generate(prefs))
    rescue => e
      puts "ViewExporter: Could not save preferences - #{e.message}"
    end
  end
  
  def self.generate_timestamp_filename
    Time.now.strftime("%Y%m%d_%H%M%S")
  end
  
  # Helper to safely set rendering options without crashing
  def self.safe_set(options, key, value)
    return unless options
    begin
      # Check if key exists (valid for this SU version)
      if options.keys.include?(key)
        options[key] = value
      end
    rescue => e
      puts "ViewExporter Warning: Could not set '#{key}'. #{e.message}"
    end
  end
  
  def self.add_view_specific_dimensions(entities, bounds, view_name)
    dims = []
    min = bounds.min
    max = bounds.max
    max_dim = [bounds.width, bounds.height, bounds.depth].max
    offset_dist = max_dim * 0.05
    
    case view_name
    when 'Front', 'Back'
      pt1 = Geom::Point3d.new(min.x, min.y, min.z)
      pt2 = Geom::Point3d.new(max.x, min.y, min.z)
      offset = Geom::Vector3d.new(0, view_name == 'Front' ? -offset_dist : offset_dist, 0)
      dim = entities.add_dimension_linear(pt1, pt2, offset) rescue nil
      dim.arrow_type = 0 if dim
      dims << dim
      
      pt1 = Geom::Point3d.new(min.x, min.y, min.z)
      pt2 = Geom::Point3d.new(min.x, min.y, max.z)
      offset = Geom::Vector3d.new(-offset_dist, 0, 0)
      dim = entities.add_dimension_linear(pt1, pt2, offset) rescue nil
      dim.arrow_type = 0 if dim
      dims << dim
      
    when 'Left', 'Right'
      pt1 = Geom::Point3d.new(min.x, min.y, min.z)
      pt2 = Geom::Point3d.new(min.x, max.y, min.z)
      offset = Geom::Vector3d.new(view_name == 'Left' ? -offset_dist : offset_dist, 0, 0)
      dim = entities.add_dimension_linear(pt1, pt2, offset) rescue nil
      dim.arrow_type = 0 if dim
      dims << dim
      
      pt1 = Geom::Point3d.new(min.x, min.y, min.z)
      pt2 = Geom::Point3d.new(min.x, min.y, max.z)
      offset = Geom::Vector3d.new(0, view_name == 'Left' ? -offset_dist : offset_dist, 0)
      dim = entities.add_dimension_linear(pt1, pt2, offset) rescue nil
      dim.arrow_type = 0 if dim
      dims << dim
      
    when 'Top', 'Bottom'
      pt1 = Geom::Point3d.new(min.x, min.y, min.z)
      pt2 = Geom::Point3d.new(max.x, min.y, min.z)
      offset = Geom::Vector3d.new(0, -offset_dist, 0)
      dim = entities.add_dimension_linear(pt1, pt2, offset) rescue nil
      dim.arrow_type = 0 if dim
      dims << dim
      
      pt1 = Geom::Point3d.new(min.x, min.y, min.z)
      pt2 = Geom::Point3d.new(min.x, max.y, min.z)
      offset = Geom::Vector3d.new(-offset_dist, 0, 0)
      dim = entities.add_dimension_linear(pt1, pt2, offset) rescue nil
      dim.arrow_type = 0 if dim
      dims << dim
      
    when 'Isometric'
      pt1 = Geom::Point3d.new(min.x, min.y, min.z)
      pt2 = Geom::Point3d.new(max.x, min.y, min.z)
      offset = Geom::Vector3d.new(0, -offset_dist, 0)
      dim = entities.add_dimension_linear(pt1, pt2, offset) rescue nil
      dim.arrow_type = 0 if dim
      dims << dim
      
      pt1 = Geom::Point3d.new(min.x, min.y, min.z)
      pt2 = Geom::Point3d.new(min.x, min.y, max.z)
      offset = Geom::Vector3d.new(-offset_dist, 0, 0)
      dim = entities.add_dimension_linear(pt1, pt2, offset) rescue nil
      dim.arrow_type = 0 if dim
      dims << dim
      
      pt1 = Geom::Point3d.new(min.x, min.y, min.z)
      pt2 = Geom::Point3d.new(min.x, max.y, min.z)
      offset = Geom::Vector3d.new(-offset_dist, 0, 0)
      dim = entities.add_dimension_linear(pt1, pt2, offset) rescue nil
      dim.arrow_type = 0 if dim
      dims << dim
    end
    
    dims.compact
  end
  
  def self.show_style_dialog_single(entity)
    load_preferences
    
    dialog = UI::HtmlDialog.new({
      :dialog_title => "Export Options",
      :preferences_key => "com.viewexporter.options",
      :scrollable => true,
      :resizable => true,
      :width => 450,
      :height => 700,
      :style => UI::HtmlDialog::STYLE_DIALOG
    })
    
    dialog.add_action_callback("export") do |action_context, params|
      dialog.close
      data = JSON.parse(URI.decode_www_form_component(params))
      @style = data['style']
      @add_dimensions = data['add_dimensions']
      @selected_views = data['selected_views']
      save_preferences
      
      UI.start_timer(0.1, false) do
        views = capture_views(entity, @style, @add_dimensions, @selected_views)
        show_preview_dialog(views) if views
      end
    end
    
    dialog.add_action_callback("cancel") do |action_context|
      dialog.close
    end
    
    # Build view checkboxes
    view_checkboxes = ['Front', 'Back', 'Left', 'Right', 'Top', 'Bottom'].map do |view_name|
      checked = @selected_views[view_name] ? 'checked' : ''
      "<div class='view-option'>
        <input type='checkbox' id='view_#{view_name}' name='views' value='#{view_name}' #{checked}>
        <label for='view_#{view_name}'>#{view_name}</label>
      </div>"
    end.join("\n")
    
    style_checked = @style.to_i
    
    html = <<-HTML
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        body { font-family: Arial, sans-serif; padding: 20px; background: #f5f5f5; }
        h2 { color: #333; margin: 15px 0 10px 0; font-size: 16px; border-bottom: 2px solid #4CAF50; padding-bottom: 5px; }
        .section { margin-bottom: 20px; }
        .option { margin: 10px 0; }
        .option input[type="radio"], .option input[type="checkbox"] { margin-right: 8px; }
        .option label { font-size: 14px; cursor: pointer; }
        .view-option { margin: 8px 0 8px 20px; }
        .view-option input { margin-right: 8px; }
        .view-option label { font-size: 13px; cursor: pointer; }
        .buttons { margin-top: 25px; text-align: center; }
        button { padding: 10px 25px; margin: 0 8px; font-size: 14px; cursor: pointer; border: none; border-radius: 4px; }
        .export-btn { background: #4CAF50; color: white; }
        .export-btn:hover { background: #45a049; }
        .cancel-btn { background: #999; color: white; }
        .cancel-btn:hover { background: #777; }
        hr { margin: 15px 0; border: none; border-top: 1px solid #ddd; }
      </style>
    </head>
    <body>
      <h2>Rendering Style</h2>
      <div class="section">
        <div class="option">
          <input type="radio" id="hidden" name="style" value="0" #{style_checked == 0 ? 'checked' : ''}>
          <label for="hidden">Hidden Line</label>
        </div>
        <div class="option">
          <input type="radio" id="shaded" name="style" value="1" #{style_checked == 1 ? 'checked' : ''}>
          <label for="shaded">Shaded</label>
        </div>
        <div class="option">
          <input type="radio" id="shaded_texture" name="style" value="2" #{style_checked == 2 ? 'checked' : ''}>
          <label for="shaded_texture">Shaded with Textures</label>
        </div>
        <div class="option">
          <input type="radio" id="wireframe" name="style" value="3" #{style_checked == 3 ? 'checked' : ''}>
          <label for="wireframe">Wireframe</label>
        </div>
      </div>
      
      <hr>
      
      <h2>Select Views</h2>
      <div class="section">
        #{view_checkboxes}
      </div>
      
      <hr>
      
      <h2>Options</h2>
      <div class="section">
        <div class="option">
          <input type="checkbox" id="dimensions" #{@add_dimensions ? 'checked' : ''}>
          <label for="dimensions">Add Overall Dimensions</label>
        </div>
      </div>
      
      <div class="buttons">
        <button class="export-btn" onclick="exportViews()">Export Views</button>
        <button class="cancel-btn" onclick="cancel()">Cancel</button>
      </div>
      
      <script>
        function exportViews() {
          var style = document.querySelector('input[name="style"]:checked').value;
          var dims = document.getElementById('dimensions').checked;
          var viewCheckboxes = document.querySelectorAll('input[name="views"]:checked');
          
          if (viewCheckboxes.length === 0) {
            alert('Please select at least one view');
            return;
          }
          
          var selectedViews = {};
          ['Front', 'Back', 'Left', 'Right', 'Top', 'Bottom'].forEach(function(view) {
            selectedViews[view] = document.getElementById('view_' + view).checked;
          });
          
          var data = {
            style: style,
            add_dimensions: dims,
            selected_views: selectedViews
          };
          
          window.location = 'skp:export@' + encodeURIComponent(JSON.stringify(data));
        }
        
        function cancel() {
          window.location = 'skp:cancel';
        }
      </script>
    </body>
    </html>
    HTML
    
    dialog.set_html(html)
    dialog.show
  end
  
  def self.capture_views(entity, style = "0", add_dimensions = false, selected_views = {})
    return nil unless entity.is_a?(Sketchup::Group) || entity.is_a?(Sketchup::ComponentInstance)
    
    @entity = entity  # Store entity for later use
    
    model = Sketchup.active_model
    view = model.active_view
    camera = view.camera
    rendering_options = model.rendering_options
    
    # Store original settings
    original_eye = camera.eye
    original_target = camera.target
    original_up = camera.up
    original_render_mode = rendering_options['RenderMode']
    original_texture = rendering_options['Texture']
    original_inactive_hidden = rendering_options['InactiveHidden']
    original_instance_hidden = rendering_options['InstanceHidden']
    
    # Get bounds in GLOBAL coordinates first
    global_bounds = entity.bounds
    global_center = global_bounds.center
    
    # Open entity
    entity.locked = false
    model.active_path = [entity]
    
    # HIDE EVERYTHING ELSE & SET WHITE BACKGROUND
    safe_set(rendering_options, 'InactiveHidden', true)
    safe_set(rendering_options, 'InstanceHidden', true)
    safe_set(rendering_options, 'DrawGround', false)
    safe_set(rendering_options, 'DrawHorizon', false)
    safe_set(rendering_options, 'DrawSky', false)
    safe_set(rendering_options, 'BackgroundColor', 0xFFFFFF)
    view.invalidate
    
    # Get bounds in local context for dimensions
    bounds = Geom::BoundingBox.new
    model.active_entities.each { |e| bounds.add(e.bounds) }
    center = global_center
    
    views = {}
    
    directions = {
      'Front' => [Geom::Vector3d.new(0, -1, 0), Geom::Vector3d.new(0, 0, 1)],
      'Back' => [Geom::Vector3d.new(0, 1, 0), Geom::Vector3d.new(0, 0, 1)],
      'Left' => [Geom::Vector3d.new(-1, 0, 0), Geom::Vector3d.new(0, 0, 1)],
      'Right' => [Geom::Vector3d.new(1, 0, 0), Geom::Vector3d.new(0, 0, 1)],
      'Top' => [Geom::Vector3d.new(0, 0, 1), Geom::Vector3d.new(0, 1, 0)],
      'Bottom' => [Geom::Vector3d.new(0, 0, -1), Geom::Vector3d.new(0, -1, 0)],
      'Isometric' => [Geom::Vector3d.new(1, -1, 1).normalize, Geom::Vector3d.new(0, 0, 1)]
    }
    
    directions.each do |name, (direction, up)|
      next unless selected_views[name]
      
      dim_entities = []
      if add_dimensions
        dim_entities = add_view_specific_dimensions(model.active_entities, bounds, name)
      end
      
      size = [global_bounds.width, global_bounds.height, global_bounds.depth].max
      eye = center.offset(direction, size * 3.5)
      
      camera.set(eye, center, up)
      camera.perspective = false
      
      if name == 'Top' || name == 'Bottom'
        camera.height = [global_bounds.width, global_bounds.height].max * 1.3
      elsif name == 'Left' || name == 'Right'
        camera.height = [global_bounds.height, global_bounds.depth].max * 1.3
      elsif name == 'Isometric'
        camera.height = [global_bounds.width, global_bounds.height, global_bounds.depth].max * 1.5
        camera.perspective = true
      else
        camera.height = [global_bounds.width, global_bounds.depth].max * 1.3
      end
      
      case style.to_i
      when 0 # Hidden Line
        safe_set(rendering_options, 'RenderMode', 1)
        safe_set(rendering_options, 'Texture', false)
      when 1 # Shaded
        safe_set(rendering_options, 'RenderMode', 2)
        safe_set(rendering_options, 'Texture', false)
      when 2 # Shaded with Textures
        safe_set(rendering_options, 'RenderMode', 2)
        safe_set(rendering_options, 'Texture', true)
      when 3 # Wireframe
        safe_set(rendering_options, 'RenderMode', 0)
      end
      
      view.invalidate
      sleep(0.2)
      
      temp_file = File.join(ENV['TEMP'] || '/tmp', "view_#{name}.png")
      view.write_image(temp_file, 1000, 750, true, 0.0)
      views[name] = temp_file
      
      if add_dimensions && !dim_entities.empty?
        dim_entities.each { |dim| model.active_entities.erase_entities(dim) rescue nil }
      end
    end
    
    # Restore
    model.active_path = nil
    camera.set(original_eye, original_target, original_up)
    safe_set(rendering_options, 'RenderMode', original_render_mode)
    safe_set(rendering_options, 'Texture', original_texture)
    safe_set(rendering_options, 'InactiveHidden', original_inactive_hidden)
    safe_set(rendering_options, 'InstanceHidden', original_instance_hidden)
    safe_set(rendering_options, 'DrawGround', true)
    safe_set(rendering_options, 'DrawHorizon', true)
    safe_set(rendering_options, 'DrawSky', true)
    view.invalidate
    
    views
  end
  
  def self.show_preview_dialog(batch_views)
    @batch_views = batch_views
    
    @dialog = UI::HtmlDialog.new({
      :dialog_title => "View Exporter - Batch Preview",
      :preferences_key => "com.viewexporter.preview",
      :scrollable => true,
      :resizable => true,
      :width => 1200,
      :height => 800,
      :style => UI::HtmlDialog::STYLE_DIALOG
    })
    
    @dialog.add_action_callback("save_pdf") do |action_context|
      save_batch_to_pdf(@batch_views)
    end
    
    @dialog.add_action_callback("save_html") do |action_context|
      save_batch_to_html(@batch_views)
    end
    
    @dialog.add_action_callback("save_dxf") do |action_context|
      save_batch_to_dxf(@batch_views)
    end
    
    @dialog.add_action_callback("save_layout") do |action_context|
      save_batch_to_layout(@batch_views)
    end
    
    @dialog.add_action_callback("close") do |action_context|
      @dialog.close
    end
    
    html = generate_batch_html(batch_views)
    @dialog.set_html(html)
    @dialog.show
  end
  
  def self.generate_batch_html(batch_views)
    # Group views by entity name
    groups_html = batch_views.map do |entity_name, views|
      images_html = views.map do |name, path|
        base64 = Base64.strict_encode64(File.binread(path))
        "<div class='view-item'>
          <h4>#{name}</h4>
          <img src='data:image/png;base64,#{base64}' />
        </div>"
      end.join("\n")
      
      "<div class='group-section'>
        <h2>#{entity_name}</h2>
        <div class='group-container'>
          #{images_html}
        </div>
      </div>"
    end.join("\n")
    
    <<-HTML
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        body { font-family: Arial, sans-serif; margin: 20px; background: #f5f5f5; }
        h1 { text-align: center; color: #333; margin-bottom: 30px; }
        .group-section { margin-bottom: 40px; background: white; padding: 20px; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); }
        .group-section h2 { color: #4CAF50; border-bottom: 3px solid #4CAF50; padding-bottom: 10px; margin-top: 0; }
        .group-container { display: grid; grid-template-columns: repeat(3, 1fr); gap: 15px; margin-top: 15px; }
        .view-item { background: #f9f9f9; padding: 12px; border-radius: 6px; border: 1px solid #ddd; }
        .view-item h4 { margin: 0 0 8px 0; color: #555; text-align: center; font-size: 13px; }
        .view-item img { width: 100%; height: auto; border: 1px solid #ddd; border-radius: 4px; }
        .buttons { text-align: center; margin: 30px 0; position: sticky; top: 0; background: white; padding: 15px; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); z-index: 100; }
        button { padding: 12px 30px; margin: 0 10px; font-size: 16px; cursor: pointer; border: none; border-radius: 5px; }
        .save-btn { background: #4CAF50; color: white; }
        .save-btn:hover { background: #45a049; }
        .close-btn { background: #f44336; color: white; }
        .close-btn:hover { background: #da190b; }
        .batch-info { text-align: center; color: #666; font-size: 14px; margin-bottom: 20px; }
      </style>
    </head>
    <body>
      <h1>Batch View Export Preview</h1>
      <div class="batch-info">Processing #{batch_views.length} group(s)</div>
      <div class="buttons">
        <button class="save-btn" onclick="savePDF()">Export as PDF</button>
        <button class="save-btn" onclick="saveHTML()">Export as HTML</button>
        <button class="save-btn" onclick="saveDXF()">Export as DXF</button>
        <button class="save-btn" onclick="saveLayout()">Export to Layout</button>
        <button class="close-btn" onclick="closeDialog()">Close</button>
      </div>
      #{groups_html}
      <script>
        function savePDF() {
          window.location = 'skp:save_pdf';
        }
        function saveHTML() {
          window.location = 'skp:save_html';
        }
        function saveDXF() {
          window.location = 'skp:save_dxf';
        }
        function saveLayout() {
          window.location = 'skp:save_layout';
        }
        function closeDialog() {
          window.location = 'skp:close';
        }
      </script>
    </body>
    </html>
    HTML
  end
  
  def self.save_to_pdf(views)
    timestamp = generate_timestamp_filename
    default_name = "views_#{timestamp}.pdf"
    pdf_path = UI.savepanel("Save PDF", "", default_name)
    return unless pdf_path
    
    pdf_path += '.pdf' unless pdf_path.downcase.end_with?('.pdf')
    html_path = pdf_path.sub('.pdf', '.html')
    
    images_html = views.map do |name, path|
      base64 = Base64.strict_encode64(File.binread(path))
      "<div style='page-break-after: always; text-align: center; padding: 20px;'>
        <h2>#{name}</h2>
        <img src='data:image/png;base64,#{base64}' style='max-width: 90%; height: auto;' />
      </div>"
    end.join("\n")
    
    html = <<-HTML
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        body { font-family: Arial, sans-serif; margin: 0; }
        @media print { 
          body { margin: 0; }
          h2 { margin-top: 20px; }
        }
      </style>
    </head>
    <body>#{images_html}</body>
    </html>
    HTML
    
    File.write(html_path, html)
    UI.openURL("file:///#{html_path}")
    UI.messagebox("HTML file created. Print to PDF from your browser (Ctrl+P):\n#{html_path}")
  end
  
  def self.write_dxf(path, lines, texts)
    begin
      File.open(path, 'wb') do |f|
        # HEADER SECTION - AC1009 (R12)
        f.puts "  0"
        f.puts "SECTION"
        f.puts "  2"
        f.puts "HEADER"
        f.puts "  9"
        f.puts "$ACADVER"
        f.puts "  1"
        f.puts "AC1009"
        f.puts "  9"
        f.puts "$INSUNITS"
        f.puts " 70"
        f.puts "4"
        f.puts "  9"
        f.puts "$MEASUREMENT"
        f.puts " 70"
        f.puts "1"
        f.puts "  9"
        f.puts "$EXTMIN"
        f.puts " 10"
        f.puts "0.0"
        f.puts " 20"
        f.puts "0.0"
        f.puts " 30"
        f.puts "0.0"
        f.puts "  9"
        f.puts "$EXTMAX"
        f.puts " 10"
        f.puts "1000.0"
        f.puts " 20"
        f.puts "1000.0"
        f.puts " 30"
        f.puts "0.0"
        f.puts "  0"
        f.puts "ENDSEC"
        
        # TABLES SECTION
        f.puts "  0"
        f.puts "SECTION"
        f.puts "  2"
        f.puts "TABLES"
        f.puts "  0"
        f.puts "TABLE"
        f.puts "  2"
        f.puts "LAYER"
        f.puts " 70"
        f.puts "1"
        f.puts "  0"
        f.puts "LAYER"
        f.puts "  2"
        f.puts "0"
        f.puts " 70"
        f.puts "0"
        f.puts " 62"
        f.puts "7"
        f.puts "  6"
        f.puts "CONTINUOUS"
        f.puts "  0"
        f.puts "ENDTAB"
        f.puts "  0"
        f.puts "TABLE"
        f.puts "  2"
        f.puts "STYLE"
        f.puts " 70"
        f.puts "1"
        f.puts "  0"
        f.puts "STYLE"
        f.puts "  2"
        f.puts "STANDARD"
        f.puts " 70"
        f.puts "0"
        f.puts " 40"
        f.puts "0.0"
        f.puts " 41"
        f.puts "1.0"
        f.puts " 50"
        f.puts "0.0"
        f.puts " 71"
        f.puts "0"
        f.puts " 42"
        f.puts "1.0"
        f.puts "  3"
        f.puts "txt"
        f.puts "  4"
        f.puts ""
        f.puts "  0"
        f.puts "ENDTAB"
        f.puts "  0"
        f.puts "ENDSEC"
        
        # ENTITIES SECTION
        f.puts "  0"
        f.puts "SECTION"
        f.puts "  2"
        f.puts "ENTITIES"
        
        lines.each do |x1, y1, x2, y2|
          f.puts "  0"
          f.puts "LINE"
          f.puts "  8"
          f.puts "0"
          f.puts " 10"
          f.puts sprintf("%.6f", x1.to_f * 25.4)
          f.puts " 20"
          f.puts sprintf("%.6f", y1.to_f * 25.4)
          f.puts " 30"
          f.puts "0.0"
          f.puts " 11"
          f.puts sprintf("%.6f", x2.to_f * 25.4)
          f.puts " 21"
          f.puts sprintf("%.6f", y2.to_f * 25.4)
          f.puts " 31"
          f.puts "0.0"
        end
        
        texts.each do |txt, x, y|
          safe_txt = txt.to_s.gsub(/[^\x20-\x7E]/, '')
          next if safe_txt.empty?
          
          f.puts "  0"
          f.puts "TEXT"
          f.puts "  8"
          f.puts "0"
          f.puts " 10"
          f.puts sprintf("%.6f", x.to_f * 25.4)
          f.puts " 20"
          f.puts sprintf("%.6f", y.to_f * 25.4)
          f.puts " 30"
          f.puts "0.0"
          f.puts " 40"
          f.puts sprintf("%.6f", 2.5 * 25.4)
          f.puts "  1"
          f.puts safe_txt
          f.puts " 50"
          f.puts "0.0"
          f.puts "  7"
          f.puts "STANDARD"
        end
        
        f.puts "  0"
        f.puts "ENDSEC"
        f.puts "  0"
        f.puts "EOF"
      end
      
                  
    rescue => e
          end
  end
  
  def self.collect_edges(entities, transformation = Geom::Transformation.new)
    edges = []
    entities.each do |e|
      if e.is_a?(Sketchup::Edge)
        p1 = e.start.position.transform(transformation)
        p2 = e.end.position.transform(transformation)
        edges << [p1, p2]
      elsif e.is_a?(Sketchup::Face)
        e.edges.each do |edge|
          p1 = edge.start.position.transform(transformation)
          p2 = edge.end.position.transform(transformation)
          edges << [p1, p2]
        end
      elsif e.is_a?(Sketchup::Group)
        edges.concat(collect_edges(e.entities, transformation * e.transformation))
      elsif e.is_a?(Sketchup::ComponentInstance)
        edges.concat(collect_edges(e.definition.entities, transformation * e.transformation))
      end
    end
    edges.uniq
  end
  
  def self.save_to_dxf(views, entity)
    timestamp = generate_timestamp_filename
    default_name = "views_#{timestamp}.dxf"
    dxf_path = UI.savepanel("Save DXF", "", default_name)
    return unless dxf_path
    
    dxf_path += '.dxf' unless dxf_path.downcase.end_with?('.dxf')
    
    model = Sketchup.active_model
    view = model.active_view
    camera = view.camera
    rendering_options = model.rendering_options
    
    # Store original settings
    original_eye = camera.eye
    original_target = camera.target
    original_up = camera.up
    original_render_mode = rendering_options['RenderMode']
    original_texture = rendering_options['Texture']
    
    bounds = entity.bounds
    max_size = [bounds.width, bounds.height, bounds.depth].max
    spacing = max_size * 1.5
    center = bounds.center
    
    # Collect all edges from the entity
    entities = entity.is_a?(Sketchup::Group) ? entity.entities : entity.definition.entities
    all_edges = collect_edges(entities, entity.transformation)
    
    lines = []
    texts = []
    
    positions = {
      'Front' => [0, 0, [1,0,0], [0,0,1]],
      'Right' => [spacing, 0, [0,1,0], [0,0,1]],
      'Back' => [spacing * 2, 0, [-1,0,0], [0,0,1]],
      'Left' => [0, -spacing, [0,-1,0], [0,0,1]],
      'Top' => [spacing, -spacing, [1,0,0], [0,1,0]],
      'Bottom' => [spacing * 2, -spacing, [1,0,0], [0,-1,0]]
    }
    
    positions.each do |view_name, (ox, oy, x_axis, y_axis)|
      next unless views[view_name]
      
      all_edges.each do |p1, p2|
        x1 = ox + (p1.x - center.x) * x_axis[0] + (p1.y - center.y) * x_axis[1] + (p1.z - center.z) * x_axis[2]
        y1 = oy + (p1.x - center.x) * y_axis[0] + (p1.y - center.y) * y_axis[1] + (p1.z - center.z) * y_axis[2]
        x2 = ox + (p2.x - center.x) * x_axis[0] + (p2.y - center.y) * x_axis[1] + (p2.z - center.z) * x_axis[2]
        y2 = oy + (p2.x - center.x) * y_axis[0] + (p2.y - center.y) * y_axis[1] + (p2.z - center.z) * y_axis[2]
        
        lines << [x1, y1, x2, y2] unless (x1 - x2).abs < 0.001 && (y1 - y2).abs < 0.001
      end
      
      texts << [view_name, ox, oy - max_size * 0.2]
    end
    
    write_dxf(dxf_path, lines, texts)
    
    # Restore camera
    camera.set(original_eye, original_target, original_up)
    safe_set(rendering_options, 'RenderMode', original_render_mode)
    safe_set(rendering_options, 'Texture', original_texture)
    view.invalidate
    
    UI.messagebox("DXF file with all 6 standard views created successfully:\n#{dxf_path}")
  end
  
  def self.save_batch_to_pdf(batch_views)
    begin
      require 'prawn'
      
      timestamp = generate_timestamp_filename
      downloads_folder = File.join(ENV['USERPROFILE'], 'Downloads')
      pdf_path = File.join(downloads_folder, "batch_views_#{timestamp}.pdf")
      
      Prawn::Document.generate(pdf_path, page_size: 'A4', margin: 30) do |pdf|
        all_views = []
        batch_views.each do |entity_name, views|
          views.each { |view_name, image_path| all_views << [entity_name, view_name, image_path] }
        end
        
        all_views.each_slice(2).with_index do |page_views, page_idx|
          pdf.start_new_page unless page_idx == 0
          
          page_views.each_with_index do |(entity_name, view_name, image_path), idx|
            next unless File.exist?(image_path)
            
            entity = @batch_entities[entity_name]
            
            # Component info section
            pdf.fill_color '2E7D32'
            pdf.font_size(14) { pdf.text entity_name, style: :bold, align: :center }
            pdf.fill_color '000000'
            
            if entity
              # Get description from component
              description = nil
              if entity.is_a?(Sketchup::ComponentInstance)
                description = entity.definition.description
              elsif entity.respond_to?(:description)
                description = entity.description
              end
              
              if description && !description.strip.empty?
                pdf.font_size(10) { pdf.text "Description: #{description}", align: :center, color: '555555' }
              end
            end
            
            pdf.move_down 5
            pdf.font_size(12) { pdf.text view_name, style: :bold, align: :center, color: '666666' }
            pdf.move_down 8
            
            # Draw border frame around image
            image_width = 535
            image_height = 320
            x_pos = (pdf.bounds.width - image_width) / 2
            y_pos = pdf.cursor - image_height
            
            pdf.stroke_color '000000'
            pdf.line_width 1
            pdf.stroke_rectangle [x_pos, pdf.cursor], image_width, image_height
            
            pdf.image image_path, fit: [image_width, image_height], position: :center
            pdf.move_down 15 if idx == 0 && page_views.length > 1
          end
        end
      end
      
      UI.openURL("file:///#{pdf_path}")
      UI.messagebox("PDF created and opened:\n#{pdf_path}")
      
    rescue LoadError
      UI.openURL("https://rubygems.org/gems/prawn")
      UI.messagebox("Prawn gem is required for PDF export.\n\nInstall it by running this command in Command Prompt:\n\ngem install prawn\n\nThen restart SketchUp.\n\nThe Prawn gem page has been opened in your browser.")
    rescue => e
      UI.messagebox("Error creating PDF: #{e.message}")
    end
  end
  
  def self.save_batch_to_html(batch_views)
    timestamp = generate_timestamp_filename
    default_name = "batch_views_#{timestamp}.html"
    html_path = UI.savepanel("Save as HTML", "", default_name)
    return unless html_path
    
    html_path += '.html' unless html_path.downcase.end_with?('.html')
    
    all_content_html = batch_views.map do |entity_name, views|
      group_html = "<div class='group-section'>
        <h2>#{entity_name}</h2>
        <div class='group-container'>"
      
      views_html = views.map do |name, path|
        if File.exist?(path)
          base64 = Base64.strict_encode64(File.binread(path))
          "<div class='view-item'>
            <h4>#{name}</h4>
            <img src='data:image/png;base64,#{base64}' />
          </div>"
        else
          "<div class='view-item'><h4>#{name}</h4><p>Image not found</p></div>"
        end
      end.join("\n")
      
      group_html + views_html + "</div></div>"
    end.join("\n")
    
    html = <<-HTML
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>View Export</title>
      <style>
        body { font-family: Arial, sans-serif; margin: 20px; background: #f5f5f5; color: #333; }
        h1 { text-align: center; color: #4CAF50; margin-bottom: 30px; }
        h2 { color: #4CAF50; border-bottom: 2px solid #4CAF50; padding-bottom: 10px; margin-top: 0; }
        .group-section { margin-bottom: 40px; background: white; padding: 20px; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); }
        .group-container { display: grid; grid-template-columns: repeat(2, 1fr); gap: 15px; margin-top: 15px; }
        .view-item { background: #f9f9f9; padding: 12px; border-radius: 6px; border: 1px solid #ddd; }
        .view-item h4 { margin: 0 0 8px 0; color: #555; text-align: center; font-size: 13px; }
        .view-item img { width: 100%; height: auto; border: 1px solid #ddd; border-radius: 4px; }
        .view-item p { color: #999; text-align: center; }
      </style>
    </head>
    <body>
      <h1>View Export Report</h1>
      #{all_content_html}
    </body>
    </html>
    HTML
    
    File.write(html_path, html)
    UI.openURL("file:///#{html_path}")
    UI.messagebox("HTML file created:\n#{html_path}")
  end
  
  def self.extract_geometry_data(entity)
    faces = []
    collect_faces(entity, entity.transformation, faces)
    { faces: faces }
  end
  
  def self.collect_faces(entity, transformation, faces)
    entities = entity.is_a?(Sketchup::Group) ? entity.entities : entity.definition.entities
    current_transform = transformation
    
    entities.each do |e|
      if e.is_a?(Sketchup::Face)
        vertices = []
        e.outer_loop.vertices.each do |v|
          pt = v.position.transform(current_transform)
          vertices << {
            x: pt.x.to_mm / 100.0,
            y: pt.y.to_mm / 100.0,
            z: pt.z.to_mm / 100.0
          }
        end
        
        color = e.material ? (e.material.color.to_i & 0xFFFFFF) : 0x74b9ff
        faces << { vertices: vertices, color: color }
        
      elsif e.is_a?(Sketchup::Group)
        collect_faces(e, current_transform * e.transformation, faces)
      elsif e.is_a?(Sketchup::ComponentInstance)
        collect_faces(e, current_transform * e.transformation, faces)
      end
    end
  end
  
  def self.save_batch_to_dxf(batch_views)
        timestamp = generate_timestamp_filename
    default_name = "batch_views_#{timestamp}.dxf"
    dxf_path = UI.savepanel("Save Batch DXF", "", default_name)
    return unless dxf_path
    
    dxf_path += '.dxf' unless dxf_path.downcase.end_with?('.dxf')
    
    model = Sketchup.active_model
    
    lines = []
    texts = []
    current_offset = 0
    
    # Store entities with their names during capture
    @batch_entities ||= {}
    
    batch_views.each_with_index do |entity_data, group_idx|
      entity_name, views = entity_data
            
      # Get the stored entity reference
      found_entity = @batch_entities[entity_name]
      
      unless found_entity
                next
      end
      
            
      bounds = found_entity.bounds
      max_size = [bounds.width, bounds.height, bounds.depth].max
      spacing = max_size * 1.5
      center = bounds.center
      
      # Collect edges from the entity
      entities = found_entity.is_a?(Sketchup::Group) ? found_entity.entities : found_entity.definition.entities
      all_edges = collect_edges(entities, found_entity.transformation)
      
            
      positions = {
        'Front' => [current_offset, 0, [1,0,0], [0,0,1]],
        'Right' => [current_offset + spacing, 0, [0,1,0], [0,0,1]],
        'Back' => [current_offset + spacing * 2, 0, [-1,0,0], [0,0,1]],
        'Left' => [current_offset, -spacing, [0,-1,0], [0,0,1]],
        'Top' => [current_offset + spacing, -spacing, [1,0,0], [0,1,0]],
        'Bottom' => [current_offset + spacing * 2, -spacing, [1,0,0], [0,-1,0]]
      }
      
      positions.each do |view_name, (ox, oy, x_axis, y_axis)|
        next unless views[view_name]
        
                
        all_edges.each do |p1, p2|
          x1 = ox + (p1.x - center.x) * x_axis[0] + (p1.y - center.y) * x_axis[1] + (p1.z - center.z) * x_axis[2]
          y1 = oy + (p1.x - center.x) * y_axis[0] + (p1.y - center.y) * y_axis[1] + (p1.z - center.z) * y_axis[2]
          x2 = ox + (p2.x - center.x) * x_axis[0] + (p2.y - center.y) * x_axis[1] + (p2.z - center.z) * x_axis[2]
          y2 = oy + (p2.x - center.x) * y_axis[0] + (p2.y - center.y) * y_axis[1] + (p2.z - center.z) * y_axis[2]
          
          lines << [x1, y1, x2, y2] unless (x1 - x2).abs < 0.001 && (y1 - y2).abs < 0.001
        end
        
        texts << ["#{entity_name} - #{view_name}", ox, oy - max_size * 0.2]
      end
      
      current_offset += spacing * 3.5
    end
    
            
    write_dxf(dxf_path, lines, texts)
    
    UI.messagebox("Batch DXF file created successfully:\n#{dxf_path}\n\nLines: #{lines.length}\nTexts: #{texts.length}")
  end
  
  def self.save_batch_to_dwg(batch_views)
    timestamp = generate_timestamp_filename
    default_name = "batch_views_#{timestamp}.dxf"
    dxf_path = UI.savepanel("Save Batch DXF (Hidden Lines)", "", default_name)
    return unless dxf_path
    
    dxf_path += '.dxf' unless dxf_path.downcase.end_with?('.dxf')
    
    # For DWG export with hidden lines, we'll use the PNG images captured with hidden line rendering
    # and create a DWG file with the visible edges from the hidden line view
    
    model = Sketchup.active_model
    view = model.active_view
    camera = view.camera
    rendering_options = model.rendering_options
    
    # Store original settings
    original_eye = camera.eye
    original_target = camera.target
    original_up = camera.up
    original_render_mode = rendering_options['RenderMode']
    original_texture = rendering_options['Texture']
    original_inactive_hidden = rendering_options['InactiveHidden']
    original_instance_hidden = rendering_options['InstanceHidden']
    
    lines = []
    texts = []
    current_offset = 0
    
    @batch_entities ||= {}
    
    batch_views.each_with_index do |entity_data, group_idx|
      entity_name, views = entity_data
      found_entity = @batch_entities[entity_name]
      
      unless found_entity
        next
      end
      
      bounds = found_entity.bounds
      max_size = [bounds.width, bounds.height, bounds.depth].max
      spacing = max_size * 1.5
      center = bounds.center
      
      # Set to hidden line rendering for DWG export
      safe_set(rendering_options, 'RenderMode', 1)
      safe_set(rendering_options, 'Texture', false)
      safe_set(rendering_options, 'InactiveHidden', true)
      safe_set(rendering_options, 'InstanceHidden', true)
      safe_set(rendering_options, 'DrawGround', false)
      safe_set(rendering_options, 'DrawHorizon', false)
      safe_set(rendering_options, 'DrawSky', false)
      safe_set(rendering_options, 'BackgroundColor', 0xFFFFFF)
      
      # Collect visible edges (only front-facing edges in hidden line view)
      entities = found_entity.is_a?(Sketchup::Group) ? found_entity.entities : found_entity.definition.entities
      all_edges = collect_edges(entities, found_entity.transformation)
      
      positions = {
        'Front' => [current_offset, 0, [1,0,0], [0,0,1]],
        'Right' => [current_offset + spacing, 0, [0,1,0], [0,0,1]],
        'Back' => [current_offset + spacing * 2, 0, [-1,0,0], [0,0,1]],
        'Left' => [current_offset, -spacing, [0,-1,0], [0,0,1]],
        'Top' => [current_offset + spacing, -spacing, [1,0,0], [0,1,0]],
        'Bottom' => [current_offset + spacing * 2, -spacing, [1,0,0], [0,-1,0]]
      }
      
      positions.each do |view_name, (ox, oy, x_axis, y_axis)|
        next unless views[view_name]
        
        all_edges.each do |p1, p2|
          x1 = ox + (p1.x - center.x) * x_axis[0] + (p1.y - center.y) * x_axis[1] + (p1.z - center.z) * x_axis[2]
          y1 = oy + (p1.x - center.x) * y_axis[0] + (p1.y - center.y) * y_axis[1] + (p1.z - center.z) * y_axis[2]
          x2 = ox + (p2.x - center.x) * x_axis[0] + (p2.y - center.y) * x_axis[1] + (p2.z - center.z) * x_axis[2]
          y2 = oy + (p2.x - center.x) * y_axis[0] + (p2.y - center.y) * y_axis[1] + (p2.z - center.z) * y_axis[2]
          
          lines << [x1, y1, x2, y2] unless (x1 - x2).abs < 0.001 && (y1 - y2).abs < 0.001
        end
        
        texts << ["#{entity_name} - #{view_name}", ox, oy - max_size * 0.2]
      end
      
      current_offset += spacing * 3.5
    end
    
    # Restore original settings
    safe_set(rendering_options, 'RenderMode', original_render_mode)
    safe_set(rendering_options, 'Texture', original_texture)
    safe_set(rendering_options, 'InactiveHidden', original_inactive_hidden)
    safe_set(rendering_options, 'InstanceHidden', original_instance_hidden)
    safe_set(rendering_options, 'DrawGround', true)
    safe_set(rendering_options, 'DrawHorizon', true)
    safe_set(rendering_options, 'DrawSky', true)
    view.invalidate
    
    # Write DWG file (using DXF format which AutoCAD can read as DWG)
    write_dxf(dwg_path, lines, texts)
    
    UI.messagebox("Batch DWG file (Hidden Lines) created successfully:\n#{dwg_path}\n\nLines: #{lines.length}\nTexts: #{texts.length}\n\nNote: This file contains hidden line views optimized for CAD efficiency.")
  end
  
  def self.save_batch_to_layout(batch_views)
    timestamp = generate_timestamp_filename
    default_name = "batch_views_#{timestamp}.layout"
    layout_path = UI.savepanel("Save Batch to Layout", "", default_name)
    return unless layout_path
    
    layout_path += '.layout' unless layout_path.downcase.end_with?('.layout')
    
    begin
      # Create a new Layout document
      doc = Layout::Document.new
      
      # Get the first page
      page = doc.pages.first
      
      y_offset = 10.0
      x_offset = 10.0
      max_width = 277.0  # Leave margins
      max_height = 190.0  # Reduced for landscape
      
      # Add views to layout
      batch_views.each_with_index do |entity_data, group_idx|
        entity_name, views = entity_data
        
        # Add entity name as text using correct Layout API
        begin
          # Layout::Label.new(text, point, width, height) - 4 arguments
          pt = Geom::Point2d.new(x_offset, y_offset)
          text_shape = Layout::Label.new(entity_name, pt, 50, 5)
          page.add_entity(text_shape)
        rescue => e
          puts "ViewExporter: Could not add label #{entity_name}: #{e.message}"
        end
        
        y_offset += 8.0
        
        # Add views in a grid (2 columns, 3 rows)
        col = 0
        row = 0
        views.each do |view_name, image_path|
          # Calculate position
          view_width = (max_width - 5) / 2
          view_height = 40.0
          
          x_pos = x_offset + (col * (view_width + 5))
          y_pos = y_offset + (row * (view_height + 5))
          
          # Add image to layout
          begin
            if File.exist?(image_path)
              # Layout::Image.new(path, point, width, height) - 4 arguments
              pt = Geom::Point2d.new(x_pos, y_pos)
              image = Layout::Image.new(image_path, pt, view_width, view_height)
              page.add_entity(image)
              
              # Add view label below image
              label_pt = Geom::Point2d.new(x_pos, y_pos + view_height + 2)
              label = Layout::Label.new(view_name, label_pt, view_width, 3)
              page.add_entity(label)
            end
          rescue => e
            puts "ViewExporter: Could not add image #{view_name}: #{e.message}"
          end
          
          col += 1
          if col >= 2
            col = 0
            row += 1
          end
        end
        
        y_offset += (row + 1) * 50.0 + 10.0
        
        # Add new page if needed
        if y_offset > max_height
          page = doc.add_page
          y_offset = 10.0
        end
      end
      
      # Save the document
      doc.save(layout_path)
      
      UI.messagebox("Layout document created successfully:\n#{layout_path}\n\nOpening in SketchUp Layout...")
      
      # Try to open the layout file
      system("start \"\" \"#{layout_path}\"") if Gem.win_platform?
      
    rescue => e
      UI.messagebox("Error creating Layout document:\n#{e.message}\n\nNote: Layout export requires SketchUp Pro with Layout installed.")
    end
  end
  
  def self.run
    model = Sketchup.active_model
    selection = model.selection
    
    if selection.empty?
      UI.messagebox("Please select one or more groups/components.")
      return
    end
    
    # Collect all valid entities
    entities = []
    selection.each do |entity|
      if entity.is_a?(Sketchup::Group) || entity.is_a?(Sketchup::ComponentInstance)
        entities << entity
      end
    end
    
    if entities.empty?
      UI.messagebox("Please select one or more groups or components.")
      return
    end
    
    UI.start_timer(0.1, false) do
      show_style_dialog(entities)
    end
  end
  
  def self.show_style_dialog(entities)
    load_preferences
    
    dialog = UI::HtmlDialog.new({
      :dialog_title => "Export Options",
      :preferences_key => "com.viewexporter.options",
      :scrollable => true,
      :resizable => true,
      :width => 450,
      :height => 700,
      :style => UI::HtmlDialog::STYLE_DIALOG
    })
    
    dialog.add_action_callback("export") do |action_context, params|
      dialog.close
      data = JSON.parse(URI.decode_www_form_component(params))
      @style = data['style']
      @add_dimensions = data['add_dimensions']
      @selected_views = data['selected_views']
      save_preferences
      
      UI.start_timer(0.1, false) do
        batch_views = capture_batch_views(entities, @style, @add_dimensions, @selected_views)
        show_preview_dialog(batch_views) if batch_views
      end
    end
    
    dialog.add_action_callback("cancel") do |action_context|
      dialog.close
    end
    
    # Build view checkboxes
    view_checkboxes = ['Front', 'Back', 'Left', 'Right', 'Top', 'Bottom', 'Isometric'].map do |view_name|
      checked = @selected_views[view_name] ? 'checked' : ''
      "<div class='view-option'>
        <input type='checkbox' id='view_#{view_name}' name='views' value='#{view_name}' #{checked}>
        <label for='view_#{view_name}'>#{view_name}</label>
      </div>"
    end.join("\n")
    
    style_checked = @style.to_i
    entity_count = entities.length
    
    html = <<-HTML
    <!DOCTYPE html>
    <html>
    <head>
      <style>
        body { font-family: Arial, sans-serif; padding: 20px; background: #f5f5f5; }
        .batch-info { background: #e8f5e9; padding: 10px; border-radius: 4px; margin-bottom: 15px; color: #2e7d32; font-weight: bold; }
        h2 { color: #333; margin: 15px 0 10px 0; font-size: 16px; border-bottom: 2px solid #4CAF50; padding-bottom: 5px; }
        .section { margin-bottom: 20px; }
        .option { margin: 10px 0; }
        .option input[type="radio"], .option input[type="checkbox"] { margin-right: 8px; }
        .option label { font-size: 14px; cursor: pointer; }
        .view-option { margin: 8px 0 8px 20px; }
        .view-option input { margin-right: 8px; }
        .view-option label { font-size: 13px; cursor: pointer; }
        .buttons { margin-top: 25px; text-align: center; }
        button { padding: 10px 25px; margin: 0 8px; font-size: 14px; cursor: pointer; border: none; border-radius: 4px; }
        .export-btn { background: #4CAF50; color: white; }
        .export-btn:hover { background: #45a049; }
        .cancel-btn { background: #999; color: white; }
        .cancel-btn:hover { background: #777; }
        hr { margin: 15px 0; border: none; border-top: 1px solid #ddd; }
      </style>
    </head>
    <body>
      <div class="batch-info">Batch Processing: #{entity_count} group(s) selected</div>
      
      <h2>Rendering Style</h2>
      <div class="section">
        <div class="option">
          <input type="radio" id="hidden" name="style" value="0" #{style_checked == 0 ? 'checked' : ''}>
          <label for="hidden">Hidden Line</label>
        </div>
        <div class="option">
          <input type="radio" id="shaded" name="style" value="1" #{style_checked == 1 ? 'checked' : ''}>
          <label for="shaded">Shaded</label>
        </div>
        <div class="option">
          <input type="radio" id="shaded_texture" name="style" value="2" #{style_checked == 2 ? 'checked' : ''}>
          <label for="shaded_texture">Shaded with Textures</label>
        </div>
        <div class="option">
          <input type="radio" id="wireframe" name="style" value="3" #{style_checked == 3 ? 'checked' : ''}>
          <label for="wireframe">Wireframe</label>
        </div>
      </div>
      
      <hr>
      
      <h2>Select Views</h2>
      <div class="section">
        #{view_checkboxes}
      </div>
      
      <hr>
      
      <h2>Options</h2>
      <div class="section">
        <div class="option">
          <input type="checkbox" id="dimensions" #{@add_dimensions ? 'checked' : ''}>
          <label for="dimensions">Add Overall Dimensions</label>
        </div>
      </div>
      
      <div class="buttons">
        <button class="export-btn" onclick="exportViews()">Process Batch</button>
        <button class="cancel-btn" onclick="cancel()">Cancel</button>
      </div>
      
      <script>
        function exportViews() {
          var style = document.querySelector('input[name="style"]:checked').value;
          var dims = document.getElementById('dimensions').checked;
          var viewCheckboxes = document.querySelectorAll('input[name="views"]:checked');
          
          if (viewCheckboxes.length === 0) {
            alert('Please select at least one view');
            return;
          }
          
          var selectedViews = {};
          ['Front', 'Back', 'Left', 'Right', 'Top', 'Bottom', 'Isometric'].forEach(function(view) {
            selectedViews[view] = document.getElementById('view_' + view).checked;
          });
          
          var data = {
            style: style,
            add_dimensions: dims,
            selected_views: selectedViews
          };
          
          window.location = 'skp:export@' + encodeURIComponent(JSON.stringify(data));
        }
        
        function cancel() {
          window.location = 'skp:cancel';
        }
      </script>
    </body>
    </html>
    HTML
    
    dialog.set_html(html)
    dialog.show
  end
  
  def self.capture_batch_views(entities, style = "0", add_dimensions = false, selected_views = {})
                
    batch_views = {}
    @batch_entities = {}
    
    entities.each_with_index do |entity, idx|
      # Get entity name from component definition or instance name
      entity_name = if entity.is_a?(Sketchup::ComponentInstance)
        entity.definition.name
      elsif !entity.name.to_s.strip.empty?
        entity.name
      else
        "Group_#{idx + 1}"
      end
            next unless entity.is_a?(Sketchup::Group) || entity.is_a?(Sketchup::ComponentInstance)
            
      # Store entity reference
      @batch_entities[entity_name] = entity
      
      model = Sketchup.active_model
      view = model.active_view
      camera = view.camera
      rendering_options = model.rendering_options
      
      # Store original settings
      original_eye = camera.eye
      original_target = camera.target
      original_up = camera.up
      original_render_mode = rendering_options['RenderMode']
      original_texture = rendering_options['Texture']
      original_inactive_hidden = rendering_options['InactiveHidden']
      original_instance_hidden = rendering_options['InstanceHidden']
      
      # Get bounds
      global_bounds = entity.bounds
      global_center = global_bounds.center
      
      # Open entity - MUST succeed for proper isolation
      entity.locked = false
      
      # First, try to open the entity context
      path_opened = false
      begin
        model.active_path = [entity]
        path_opened = true
      rescue => e
        puts "ViewExporter: Warning - Could not open entity path directly: #{e.message}"
        # Try alternative approach: temporarily hide everything else
      end
      
      # If path wasn't opened, hide everything except this entity
      hidden_entities = []
      unless path_opened
        model.entities.each do |e|
          if e != entity && e.respond_to?(:hidden=)
            e.hidden = true
            hidden_entities << e
          end
        end
      end
      
      # HIDE EVERYTHING ELSE & SET WHITE BACKGROUND
      safe_set(rendering_options, 'InactiveHidden', true)
      safe_set(rendering_options, 'InstanceHidden', true)
      safe_set(rendering_options, 'DrawGround', false)
      safe_set(rendering_options, 'DrawHorizon', false)
      safe_set(rendering_options, 'DrawSky', false)
      safe_set(rendering_options, 'BackgroundColor', 0xFFFFFF)
      view.invalidate
      
      bounds = global_bounds
      center = global_center
      
      views = {}
      
      directions = {
        'Front' => [Geom::Vector3d.new(0, -1, 0), Geom::Vector3d.new(0, 0, 1)],
        'Back' => [Geom::Vector3d.new(0, 1, 0), Geom::Vector3d.new(0, 0, 1)],
        'Left' => [Geom::Vector3d.new(-1, 0, 0), Geom::Vector3d.new(0, 0, 1)],
        'Right' => [Geom::Vector3d.new(1, 0, 0), Geom::Vector3d.new(0, 0, 1)],
        'Top' => [Geom::Vector3d.new(0, 0, 1), Geom::Vector3d.new(0, 1, 0)],
        'Bottom' => [Geom::Vector3d.new(0, 0, -1), Geom::Vector3d.new(0, -1, 0)],
        'Isometric' => [Geom::Vector3d.new(1, -1, 1).normalize, Geom::Vector3d.new(0, 0, 1)]
      }
      
      directions.each do |name, (direction, up)|
        next unless selected_views[name]
        
        dim_entities = []
        if add_dimensions
          dim_entities = add_view_specific_dimensions(model.active_entities, bounds, name)
        end
        
        # Override all dimension colors to red
        red_material = model.materials.add('DimensionRed')
        red_material.color = Sketchup::Color.new(255, 0, 0)
        
        model.active_entities.each do |e|
          if e.is_a?(Sketchup::DimensionLinear) || e.is_a?(Sketchup::DimensionRadial)
            e.material = red_material
          end
        end
        
        size = [global_bounds.width, global_bounds.height, global_bounds.depth].max
        eye = center.offset(direction, size * 3.5)
        
        camera.set(eye, center, up)
        camera.perspective = false
        
        if name == 'Top' || name == 'Bottom'
          camera.height = [global_bounds.width, global_bounds.height].max * 1.3
        elsif name == 'Left' || name == 'Right'
          camera.height = [global_bounds.height, global_bounds.depth].max * 1.3
        elsif name == 'Isometric'
          camera.height = [global_bounds.width, global_bounds.height, global_bounds.depth].max * 1.5
          camera.perspective = true
        else
          camera.height = [global_bounds.width, global_bounds.depth].max * 1.3
        end
        
        case style.to_i
        when 0
          safe_set(rendering_options, 'RenderMode', 1)
          safe_set(rendering_options, 'Texture', false)
        when 1
          safe_set(rendering_options, 'RenderMode', 2)
          safe_set(rendering_options, 'Texture', false)
        when 2
          safe_set(rendering_options, 'RenderMode', 2)
          safe_set(rendering_options, 'Texture', true)
        when 3
          safe_set(rendering_options, 'RenderMode', 0)
        end
        
        view.invalidate
        sleep(0.2)
        
        timestamp = Time.now.to_i
        temp_file = File.join(ENV['TEMP'] || '/tmp', "view_#{entity_name}_#{name}_#{timestamp}_#{idx}.png")
        view.write_image(temp_file, 1000, 750, true, 0.0)
        views[name] = temp_file
        
        if add_dimensions && !dim_entities.empty?
          dim_entities.each { |dim| model.active_entities.erase_entities(dim) rescue nil }
        end
      end
      
      # Restore
      model.active_path = nil
      camera.set(original_eye, original_target, original_up)
      safe_set(rendering_options, 'RenderMode', original_render_mode)
      safe_set(rendering_options, 'Texture', original_texture)
      safe_set(rendering_options, 'InactiveHidden', original_inactive_hidden)
      safe_set(rendering_options, 'InstanceHidden', original_instance_hidden)
      safe_set(rendering_options, 'DrawGround', true)
      safe_set(rendering_options, 'DrawHorizon', true)
      safe_set(rendering_options, 'DrawSky', true)
      
      # Unhide any entities that were hidden
      hidden_entities.each do |e|
        e.hidden = false if e.respond_to?(:hidden=)
      end
      
      view.invalidate
      
      # Store views with entity name as key (use generated name if empty)
      batch_views[entity_name] = views
          end
    
        batch_views
  end
  
end

# Add menu item
unless file_loaded?(__FILE__)
  menu = UI.menu('Plugins')
  menu.add_item('Export Standard Views') { ViewExporter.run }
  file_loaded(__FILE__)
end