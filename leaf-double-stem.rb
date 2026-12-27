module DynamicLeafGenerator
  @dialog = nil

  GOLD_COLOR  = Sketchup::Color.new(212, 175, 55)
  GREY_COLOR  = Sketchup::Color.new(160, 160, 165)

  def self.build_leaf_cluster(params)
    model = Sketchup.active_model
    model.start_operation('Update Leaf Cluster', true)

    if @leaf_group && @leaf_group.valid?
      model.active_entities.erase_entities(@leaf_group)
    end

    @leaf_group = model.active_entities.add_group
    @leaf_group.name = "Dynamic Leaf Cluster"
    main_entities = @leaf_group.entities

    # Extract parameters
    count         = params['count'].to_i
    spread_angle  = params['spread_angle'].to_f
    center_radius = (params['center_diameter'].to_f / 2.0).mm
    stem_spacing  = params['stem_spacing'].to_f.cm
    length        = params['length'].to_f.cm
    max_width     = params['max_width'].to_f.cm
    curvature     = params['curvature'].to_f.cm
    cupping       = params['cupping'].to_f.cm
    border_size   = params['border_size'].to_f.cm
    segments      = params['segments'].to_i
    is_flat       = params['is_flat']
    stem_height   = params['base_z'].to_f.cm   # stems extend downward by this amount
    tip_z         = params['tip_z'].to_f.cm
    avoid_collision = params['avoid_collision']

    # Leaf surface anchored at z=0. Stems grow downward to -stem_height.
    base_z = 0.0

    # --- Materials ---
    materials = model.materials

    leaf_mat = materials['Leaf Surface'] || materials.add('Leaf Surface')
    leaf_mat.color = Sketchup::Color.new(212, 175, 55)
    leaf_mat.alpha = 0.55

    gold_mat = materials['Border Gold'] || materials.add('Border Gold')
    gold_mat.color = GOLD_COLOR

    grey_mat = materials['Border Grey'] || materials.add('Border Grey')
    grey_mat.color = GREY_COLOR

    angle_step  = count > 1 ? (spread_angle / (spread_angle == 360 ? count : (count - 1))) : 0
    start_angle = spread_angle == 360 ? 0 : -(spread_angle / 2.0)
    half_stem   = stem_spacing / 2.0

    # ── Collision avoidance: compute per-leaf tip_z and curvature offsets ──────
    # Strategy: rank each leaf by how "central" it is in the spread.
    # More central = higher tier = raised more so it arcs over its neighbors.
    # The tier lift per step = max_width * 0.6 (enough to clear the neighbor).
    leaf_tip_z      = Array.new(count, tip_z)
    leaf_curvature  = Array.new(count, curvature)

    if avoid_collision && count > 1
      # For each leaf, compute angular distance from the nearest edge of the spread.
      # Normalize 0..1 where 0=outermost, 1=centermost.
      center_angle = start_angle + ((count - 1) / 2.0) * angle_step
      max_dist = ((count - 1) / 2.0) * angle_step.abs

      # Assign tier: round to integer so leaves at same distance share a tier
      tiers = (0...count).map do |k|
        angle_k = start_angle + k * angle_step
        dist = (angle_k - center_angle).abs
        max_dist > 0 ? (((max_dist - dist) / angle_step.abs).round) : 0
      end

      # Each tier raises tip_z by enough to visually clear the one below.
      # We use max_width * 0.5 per tier as a practical lift increment.
      lift_per_tier = [max_width * 0.5, 10.cm].max
      curve_per_tier = [curvature * 0.3, 5.cm].max

      tiers.each_with_index do |tier, k|
        leaf_tip_z[k]     = tip_z     + tier * lift_per_tier
        leaf_curvature[k] = curvature + tier * curve_per_tier
      end
    end
    # ───────────────────────────────────────────────────────────────────────────

    (0...count).each do |k|
      current_angle = start_angle + (k * angle_step)
      rot_transform = Geom::Transformation.rotation(ORIGIN, Z_AXIS, current_angle.degrees)

      leaf_group = main_entities.add_group
      leaf_group.name = "Leaf #{k + 1}"
      entities = leaf_group.entities

      border_mat = k.even? ? gold_mat : grey_mat

      # Use per-leaf overrides when collision avoidance is on
      eff_tip_z     = leaf_tip_z[k]
      eff_curvature = leaf_curvature[k]

      # ── 1. Build grid ──────────────────────────────────────────────
      grid           = []
      left_edge_pts  = []
      right_edge_pts = []

      (0..segments).each do |i|
        t        = i.to_f / segments
        y        = center_radius + (t * length)
        linear_z = base_z + (eff_tip_z - base_z) * t
        z_center = linear_z + Math.sin(t * Math::PI) * eff_curvature

        w = stem_spacing * (1.0 - t) + Math.sin(t * Math::PI) * max_width

        row = []
        cross_segs = is_flat ? 2 : 8
        (-cross_segs / 2..cross_segs / 2).each do |j|
          ct = j.to_f / (cross_segs / 2)
          x  = ct * (w / 2.0)
          z  = is_flat ? z_center : z_center - (ct**2 - 1) * cupping * Math.sin(t * Math::PI)
          row << Geom::Point3d.new(x, y, z)
        end

        grid           << row
        left_edge_pts  << row.first
        right_edge_pts << row.last
      end

      # ── 2. Build leaf mesh ─────────────────────────────────────────
      mesh_group = entities.add_group
      mesh_group.name = "Leaf #{k + 1} Surface"
      mesh_ents = mesh_group.entities

      (0...segments).each do |i|
        (0...grid[i].length - 1).each do |j|
          p1, p2 = grid[i][j],         grid[i][j + 1]
          p3, p4 = grid[i + 1][j + 1], grid[i + 1][j]
          begin
            f1 = mesh_ents.add_face(p1, p2, p3)
            f2 = mesh_ents.add_face(p1, p3, p4)
            [f1, f2].compact.each do |f|
              f.material      = leaf_mat
              f.back_material = leaf_mat
              f.edges.each { |e| e.soft = true; e.smooth = true }
            end
          rescue StandardError
          end
        end
      end

      # ── 3. Build border path ───────────────────────────────────────
      # Stems go downward from z=0 to z=-stem_height.
      # Leaf edge starts at z=0 (base_z=0).
      if border_size > 0 && stem_height.abs > 0.1.cm

        stem_bottom_right = Geom::Point3d.new( half_stem, center_radius, -stem_height)
        stem_bottom_left  = Geom::Point3d.new(-half_stem, center_radius, -stem_height)

        continuous_path = []
        continuous_path << stem_bottom_right               # bottom of right stem
        continuous_path << Geom::Point3d.new( half_stem, center_radius, 0)  # stem top right = leaf base right
        continuous_path.concat(right_edge_pts)             # right leaf edge base→tip
        continuous_path.concat(left_edge_pts.reverse)      # left leaf edge tip→base
        continuous_path << Geom::Point3d.new(-half_stem, center_radius, 0)  # stem top left = leaf base left
        continuous_path << stem_bottom_left                # bottom of left stem

        create_continuous_square_border(entities, continuous_path, border_size, border_mat)
      end

      leaf_group.transform!(rot_transform)
    end

    model.commit_operation
  end

  # Quadratic bezier corner: smoothly rounds the angle at `corner`
  # between the segment coming from `pt_before` and going to `pt_after`.
  # Returns `steps+1` points starting near pt_before and ending near pt_after.
  def self.bezier_corner(pt_before, corner, pt_after, steps)
    # Pull back 30% from corner along each incoming/outgoing direction
    ratio = 0.3
    p0 = Geom::Point3d.new(
      corner.x + (pt_before.x - corner.x) * ratio,
      corner.y + (pt_before.y - corner.y) * ratio,
      corner.z + (pt_before.z - corner.z) * ratio
    )
    p2 = Geom::Point3d.new(
      corner.x + (pt_after.x - corner.x) * ratio,
      corner.y + (pt_after.y - corner.y) * ratio,
      corner.z + (pt_after.z - corner.z) * ratio
    )
    p1 = corner  # control point

    pts = []
    (0..steps).each do |i|
      t  = i.to_f / steps
      mt = 1.0 - t
      x  = mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x
      y  = mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y
      z  = mt * mt * p0.z + 2 * mt * t * p1.z + t * t * p2.z
      pts << Geom::Point3d.new(x, y, z)
    end
    pts
  end

  def self.create_continuous_square_border(entities, path_pts, size, material)
    log_path = File.join(File.dirname(__FILE__), 'leaf_border_debug.log')

    clean_pts = [path_pts.first]
    path_pts.each { |pt| clean_pts << pt if pt.distance(clean_pts.last) > 0.001 }

    File.open(log_path, 'a') do |f|
      f.puts "--- create_continuous_square_border ---"
      f.puts "  input pts: #{path_pts.length}, after dedup: #{clean_pts.length}"
    end

    return if clean_pts.length < 2

    curve_edges = []
    (0...clean_pts.length - 1).each do |i|
      e = entities.add_line(clean_pts[i], clean_pts[i + 1])
      curve_edges << e if e
    end

    File.open(log_path, 'a') do |f|
      f.puts "  edges created: #{curve_edges.length}"
    end

    return if curve_edges.empty?

    start_pt  = clean_pts.first
    first_vec = (clean_pts[1] - start_pt)

    File.open(log_path, 'a') do |f|
      f.puts "  start_pt=#{start_pt.inspect} first_vec length=#{first_vec.length.round(6)}"
    end

    return if first_vec.length == 0

    normal = first_vec.normalize
    up     = normal.parallel?(Z_AXIS) ? X_AXIS : Z_AXIS
    v1     = normal.cross(up).normalize
    v2     = normal.cross(v1).normalize

    half   = size / 2.0
    sq_pts = [
      start_pt + Geom::Vector3d.linear_combination( half, v1,  half, v2),
      start_pt + Geom::Vector3d.linear_combination(-half, v1,  half, v2),
      start_pt + Geom::Vector3d.linear_combination(-half, v1, -half, v2),
      start_pt + Geom::Vector3d.linear_combination( half, v1, -half, v2)
    ]

    profile_face = entities.add_face(sq_pts)

    File.open(log_path, 'a') do |f|
      f.puts "  profile_face created: #{!profile_face.nil?}"
      f.puts "  sq_pts: #{sq_pts.map(&:inspect).join(', ')}"
    end

    return unless profile_face

    begin
      profile_face.followme(curve_edges)
      File.open(log_path, 'a') { |f| f.puts "  followme: SUCCESS" }
    rescue => e
      File.open(log_path, 'a') { |f| f.puts "  followme ERROR: #{e.message}" }
    end

    entities.grep(Sketchup::Face).each do |f|
      f.material      = material
      f.back_material = material
    end
  end

  def self.show_dialog
    if @dialog && @dialog.visible?
      @dialog.bring_to_front
      return
    end

    @dialog = UI::HtmlDialog.new(
      dialog_title:    "Hairpin Border Leaf Cluster",
      preferences_key: "com.sketchup.leaf_generator",
      scrollable:      false,
      resizable:       true,
      width:           330,
      height:          720,
      style:           UI::HtmlDialog::STYLE_DIALOG
    )

    html = <<-HTML
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Segoe UI, sans-serif; padding: 12px; background: #f5f5f5; color: #333; margin: 0; }
          .control { margin-bottom: 10px; }
          label { display: block; font-size: 12px; font-weight: bold; margin-bottom: 3px; }
          input[type=range] { width: 100%; }
          .val { float: right; color: #007acc; }
          .checkbox { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: bold; margin: 12px 0; }
          hr { border: 0; border-top: 1px solid #ddd; margin: 12px 0; }
        </style>
      </head>
      <body>
        <div class="control">
          <label>Leaf Count <span id="count_val" class="val">3</span></label>
          <input type="range" id="count" min="1" max="12" value="3" oninput="update()">
        </div>
        <div class="control">
          <label>Center Layout Diameter (mm) <span id="center_diameter_val" class="val">80</span></label>
          <input type="range" id="center_diameter" min="0" max="300" step="5" value="80" oninput="update()">
        </div>
        <div class="control">
          <label>Array Angle Arc (deg) <span id="spread_angle_val" class="val">180</span></label>
          <input type="range" id="spread_angle" min="30" max="360" step="10" value="180" oninput="update()">
        </div>
        <div class="control">
          <label>Stem-to-Stem Distance (cm) <span id="stem_spacing_val" class="val">8</span></label>
          <input type="range" id="stem_spacing" min="2" max="30" step="0.5" value="8" oninput="update()">
        </div>
        <hr>
        <div class="control">
          <label>Stem Length (cm) <span id="base_z_val" class="val">30</span></label>
          <input type="range" id="base_z" min="0" max="150" value="30" oninput="update()">
        </div>
        <div class="control">
          <label>Tip Elevation Z (cm) <span id="tip_z_val" class="val">60</span></label>
          <input type="range" id="tip_z" min="-50" max="200" value="60" oninput="update()">
        </div>
        <div class="control">
          <label>Length (cm) <span id="length_val" class="val">100</span></label>
          <input type="range" id="length" min="20" max="300" value="100" oninput="update()">
        </div>
        <div class="control">
          <label>Max Width (cm) <span id="max_width_val" class="val">25</span></label>
          <input type="range" id="max_width" min="5" max="100" value="25" oninput="update()">
        </div>
        <div class="control">
          <label>Arch Height (cm) <span id="curvature_val" class="val">30</span></label>
          <input type="range" id="curvature" min="0" max="100" value="30" oninput="update()">
        </div>
        <div class="control" id="cupping_container">
          <label>Cross Cupping (cm) <span id="cupping_val" class="val">0</span></label>
          <input type="range" id="cupping" min="0" max="30" value="0" oninput="update()">
        </div>
        <div class="control">
          <label>Border Profile Size (cm) <span id="border_size_val" class="val">1.2</span></label>
          <input type="range" id="border_size" min="0" max="5" step="0.1" value="1.2" oninput="update()">
        </div>
        <div class="control">
          <label>Segments <span id="segments_val" class="val">40</span></label>
          <input type="range" id="segments" min="10" max="80" value="40" oninput="update()">
        </div>
        <div class="checkbox">
          <input type="checkbox" id="is_flat" checked onchange="toggleFlat()">
          <label for="is_flat">Flat Surface (No Cupping)</label>
        </div>
        <div class="checkbox">
          <input type="checkbox" id="avoid_collision" onchange="update()">
          <label for="avoid_collision">Auto Collision Avoidance</label>
        </div>

        <script>
          function toggleFlat() {
            var isFlat = document.getElementById('is_flat').checked;
            document.getElementById('cupping_container').style.opacity = isFlat ? '0.4' : '1.0';
            document.getElementById('cupping').disabled = isFlat;
            update();
          }

          function update() {
            var ids = ['count','center_diameter','spread_angle','stem_spacing',
                       'base_z','tip_z','length','max_width','curvature',
                       'cupping','border_size','segments'];
            var params = {};
            ids.forEach(function(id) {
              params[id] = document.getElementById(id).value;
              var v = document.getElementById(id + '_val');
              if (v) v.innerText = params[id];
            });
            params['is_flat'] = document.getElementById('is_flat').checked;
            params['avoid_collision'] = document.getElementById('avoid_collision').checked;
            sketchup.updateLeaf(params);
          }

          window.onload = function() { toggleFlat(); }
        </script>
      </body>
      </html>
    HTML

    @dialog.set_html(html)
    @dialog.add_action_callback("updateLeaf") { |_ctx, params| build_leaf_cluster(params) }
    @dialog.show
  end
end

DynamicLeafGenerator.show_dialog
