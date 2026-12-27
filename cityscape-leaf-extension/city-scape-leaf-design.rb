module DynamicLeafGenerator
  require 'json'
  require 'fileutils'

  @dialog = nil

  # ── Preset directory ──────────────────────────────────────────────────────────
  PRESET_DIR = File.join(File.dirname(__FILE__), 'leaf_presets')

  def self.preset_dir
    FileUtils.mkdir_p(PRESET_DIR) unless Dir.exist?(PRESET_DIR)
    PRESET_DIR
  end

  def self.preset_path(name)
    File.join(preset_dir, "#{name.gsub(/[^A-Za-z0-9_\-]/, '_')}.json")
  end

  def self.list_presets
    Dir.glob(File.join(preset_dir, '*.json')).map { |f| File.basename(f, '.json') }.sort
  end

  def self.save_preset(name, params)
    File.write(preset_path(name), JSON.pretty_generate(params))
  end

  def self.load_preset(name)
    path = preset_path(name)
    return nil unless File.exist?(path)
    JSON.parse(File.read(path))
  end

  def self.delete_preset(name)
    path = preset_path(name)
    File.delete(path) if File.exist?(path)
  end

  def self.rename_preset(old_name, new_name)
    old_path = preset_path(old_name)
    new_path = preset_path(new_name)
    return false unless File.exist?(old_path)
    FileUtils.mv(old_path, new_path)
    true
  end

  # ── Geometry builder ─────────────────────────────────────────────────────────
  # While the dialog is open, every slider update erases and rebuilds @leaf_group
  # so you see changes in real time on the same group.
  # When show_dialog is called (re-launch), @leaf_group is reset to nil so the
  # next build creates a brand-new group instead of overwriting a previous session.
  def self.build_leaf_cluster(params)
    model = Sketchup.active_model
    model.start_operation('Update Leaf Cluster', true)

    # Erase the current session's group so we rebuild in place (real-time update).
    # If @leaf_group is nil (fresh open), a new group is created below.
    if @leaf_group && @leaf_group.valid?
      model.active_entities.erase_entities(@leaf_group)
    end

    leaf_group = model.active_entities.add_group
    leaf_group.name = "Dynamic Leaf Cluster"
    main_entities = leaf_group.entities
    @leaf_group = leaf_group

    # Extract global parameters
    count        = params['count'].to_i
    spread_angle = params['spread_angle'].to_f
    avoid_collision  = params['avoid_collision']
    custom_per_leaf  = params['custom_per_leaf']
    double_stem      = params['double_stem']
    stem_spacing_mm  = params['stem_spacing'].to_f   # mm, global fallback
    stem_depth_mm    = params['stem_depth'].to_f     # mm, how far stems hang DOWN from leaf base

    # Global defaults (all values from UI are in mm)
    g = {
      'center_diameter' => params['center_diameter'].to_f,
      'length'          => params['length'].to_f,
      'max_width'       => params['max_width'].to_f,
      'curvature'       => params['curvature'].to_f,
      'cupping'         => params['cupping'].to_f,
      'border_size'     => params['border_size'].to_f,
      'segments'        => params['segments'].to_i,
      'is_flat'         => params['is_flat'],
      'base_z'          => params['base_z'].to_f,
      'tip_z'           => params['tip_z'].to_f,
      'stem_spacing'    => stem_spacing_mm,
      'stem_depth'      => stem_depth_mm
    }

    # Per-leaf overrides (array of hashes, may be nil/empty when custom mode off)
    leaf_overrides = params['leaves'] || []

    # Overlap order: array of leaf indices specifying draw order (index 0 = bottom, last = top).
    # When not provided, default to natural order.
    leaf_order = params['leaf_order']
    leaf_order = (leaf_order && leaf_order.length == count) ? leaf_order.map(&:to_i) : (0...count).to_a

    # Material setup — gold metallic theme, leaf surface at 70% opacity
    materials = model.materials
    border_mat = materials['Leaf Border'] || materials.add('Leaf Border')
    border_mat.color = Sketchup::Color.new(180, 120, 20)
    leaf_mat = materials['Leaf Surface'] || materials.add('Leaf Surface')
    leaf_mat.color = Sketchup::Color.new(210, 160, 30)
    leaf_mat.alpha = 0.70

    angle_step  = count > 1 ? (spread_angle / (spread_angle == 360 ? count : (count - 1))) : 0
    start_angle = spread_angle == 360 ? 0 : -(spread_angle / 2.0)

    # Resolve per-leaf settings: merge global with any per-leaf override
    leaf_settings = (0...count).map do |k|
      ov = (custom_per_leaf && leaf_overrides[k]) ? leaf_overrides[k] : {}
      {
        'center_diameter' => (ov['center_diameter'] || g['center_diameter']).to_f,
        'length'          => (ov['length']          || g['length']).to_f,
        'max_width'       => (ov['max_width']        || g['max_width']).to_f,
        'curvature'       => (ov['curvature']        || g['curvature']).to_f,
        'cupping'         => (ov['cupping']          || g['cupping']).to_f,
        'border_size'     => (ov['border_size']      || g['border_size']).to_f,
        'segments'        => (ov['segments']         || g['segments']).to_i,
        'is_flat'         => ov.key?('is_flat')      ? ov['is_flat'] : g['is_flat'],
        'base_z'          => (ov['base_z']           || g['base_z']).to_f,
        'tip_z'           => (ov['tip_z']            || g['tip_z']).to_f,
        'stem_spacing'    => (ov['stem_spacing']     || g['stem_spacing']).to_f,
        'stem_depth'      => (ov['stem_depth']       || g['stem_depth']).to_f
      }
    end

    # --- Collision avoidance: always stagger when enabled, using per-leaf dimensions ---
    # Strategy: assign each leaf a tier (0 = base, 1 = raised) by alternating even/odd.
    # The Z lift is computed per-leaf from its own dimensions so large leaves get enough clearance.
    # We use leaf_settings (already resolved) so per-leaf overrides are respected.
    do_stagger = avoid_collision && count > 1

    # Per-leaf stagger offsets (computed after leaf_settings is resolved)
    stagger_z_offsets = (0...count).map do |k|
      ls = leaf_settings[k]
      # Raise odd-indexed leaves by the larger of: 15% of length OR 40% of max_width
      len_mm = ls['length'].to_f
      wid_mm = ls['max_width'].to_f
      [len_mm * 0.15, wid_mm * 0.40].max.mm
    end
    stagger_r_offset = 0.0  # no radial offset needed

    (0...count).each do |k|
      ls = leaf_settings[k]

      center_radius = (ls['center_diameter'] / 2.0).mm
      length        = ls['length'].mm
      max_width     = ls['max_width'].mm
      curvature     = ls['curvature'].mm
      cupping       = ls['cupping'].mm
      border_size   = ls['border_size'].mm
      segments      = ls['segments']
      is_flat       = ls['is_flat']
      base_z        = ls['base_z'].mm
      tip_z         = ls['tip_z'].mm

      current_angle = start_angle + (k * angle_step)
      rot_transform = Geom::Transformation.rotation(ORIGIN, Z_AXIS, current_angle.degrees)

      is_tier2 = do_stagger && k.odd?
      eff_center_radius = [center_radius + (is_tier2 ? stagger_r_offset : 0.0), 0.0].max
      eff_base_z        = base_z + (is_tier2 ? stagger_z_offsets[k] : 0.0)

      leaf_subgroup = main_entities.add_group
      leaf_subgroup.name = "Leaf #{k + 1}#{is_tier2 ? ' (T2)' : ''}"

      surface_group   = leaf_subgroup.entities.add_group
      surface_group.name = "Surface"
      surface_entities = surface_group.entities

      border_group    = leaf_subgroup.entities.add_group
      border_group.name = "Border"
      border_entities = border_group.entities

      grid           = []
      left_edge_pts  = []
      right_edge_pts = []

      # Arch fix: apply curvature perpendicular to the leaf chord in the Y-Z plane
      # so the arch peak is always at the geometric midpoint regardless of base_z/tip_z slope.
      # Chord vector (in Y-Z plane, unnormalized): dy=length, dz=(tip_z-base_z)
      chord_dy  = length
      chord_dz  = tip_z - eff_base_z
      chord_len = Math.sqrt(chord_dy**2 + chord_dz**2)
      # Perpendicular to chord in Y-Z plane (pointing "above" the chord): (-dz, dy) normalized
      perp_y = chord_len > 0.0001 ? -chord_dz / chord_len : 0.0
      perp_z = chord_len > 0.0001 ?  chord_dy / chord_len : 1.0

      (0..segments).each do |i|
        t        = i.to_f / segments
        # Base position along chord
        base_y   = eff_center_radius + t * chord_dy
        base_z_t = eff_base_z        + t * chord_dz
        # Arch offset: perpendicular to chord, sin-bell peaks at t=0.5
        arch_offset = Math.sin(t * Math::PI) * curvature
        y        = base_y   + arch_offset * perp_y
        z_center = base_z_t + arch_offset * perp_z
        # Double-stem mode: bake stem_spacing into base width so edge pts at t=0
        # are already at ±half_s — stems then drop straight down from those pts.
        # Same formula as leaf-double-stem.rb: stem_spacing*(1-t) + sin(t*PI)*max_width
        stem_base_w = double_stem ? (stem_spacing_mm.mm * (1.0 - t)) : 0.0
        w        = stem_base_w + Math.sin(t * Math::PI) * max_width

        cross_segments = is_flat ? 2 : 8
        row = []
        (-cross_segments / 2..cross_segments / 2).each do |j|
          ct = j.to_f / (cross_segments / 2)
          x  = ct * (w / 2.0)
          z  = is_flat ? z_center : z_center - (ct**2 - 1) * cupping * Math.sin(t * Math::PI)
          row << Geom::Point3d.new(x, y, z)
        end
        grid           << row
        left_edge_pts  << row.first
        right_edge_pts << row.last
      end

      (0...segments).each do |i|
        (0...grid[i].length - 1).each do |j|
          p1, p2, p3, p4 = grid[i][j], grid[i][j+1], grid[i+1][j+1], grid[i+1][j]
          begin
            f1 = surface_entities.add_face(p1, p2, p3)
            f2 = surface_entities.add_face(p1, p3, p4)
            [f1, f2].compact.each do |f|
              f.edges.each { |e| e.soft = true; e.smooth = true }
              f.material = leaf_mat
              f.back_material = leaf_mat
            end
          rescue StandardError; end
        end
      end

      if border_size > 0
        if double_stem
          # ── Double-stem mode: continuous hairpin border ─────────────────────────
          # In the main extension, eff_base_z is the UPWARD stem height (positive Z).
          # The leaf grid starts at y=eff_center_radius, z=eff_base_z (the stem top).
          # Stems go from z=0 (ground) UP to z=eff_base_z where the leaf attaches.
          # half_s is the X offset between the two stems.
          half_s = stem_spacing_mm.mm / 2.0

          # Leaf base edge points are grid row [0] — already at (±w/2, eff_center_radius, eff_base_z).
          # For double stem we replace the X spread with fixed ±half_s at the base.
          leaf_base_y = eff_center_radius

          log_path = File.join(File.dirname(__FILE__), 'double_stem_debug.log')
          File.open(log_path, 'a') do |f|
            f.puts "=== Leaf #{k} double_stem ==="
            f.puts "  eff_base_z=#{eff_base_z.round(4)}  eff_center_radius=#{eff_center_radius.round(4)}"
            f.puts "  half_s=#{half_s.round(4)}  stem_spacing_mm=#{stem_spacing_mm}"
            f.puts "  right_edge_pts[0]=#{right_edge_pts[0].inspect}"
            f.puts "  left_edge_pts[0]=#{left_edge_pts[0].inspect}"
            f.puts "  right_edge_pts.length=#{right_edge_pts.length}"
          end

          if eff_base_z.abs > 0.1.mm
            # With stem_base_w baked into the grid, right_edge_pts[0] is already at
            # (+half_s, leaf_base_y, eff_base_z) and left_edge_pts[0] at (-half_s, ...).
            # So stems drop straight from those points to ground — no bridging needed.
            stem_ground_right = Geom::Point3d.new( half_s, leaf_base_y, 0)
            stem_ground_left  = Geom::Point3d.new(-half_s, leaf_base_y, 0)

            continuous_path = []
            continuous_path << stem_ground_right
            continuous_path.concat(right_edge_pts)              # base→tip (right edge)
            continuous_path.concat(left_edge_pts.reverse)       # tip→base (left edge)
            continuous_path << stem_ground_left

            File.open(log_path, 'a') do |f|
              f.puts "  path_len=#{continuous_path.length}"
              f.puts "  path[0]=#{continuous_path[0].inspect}"
              f.puts "  path[1]=#{continuous_path[1].inspect}"
              f.puts "  path[2]=#{continuous_path[2].inspect}"
              f.puts "  path[-2]=#{continuous_path[-2].inspect}"
              f.puts "  path[-1]=#{continuous_path[-1].inspect}"
            end

            create_continuous_square_border(border_entities, continuous_path, border_size, border_mat)
          else
            # No stem — just U-path along leaf edges
            leaf_continuous = left_edge_pts + right_edge_pts.reverse[1..-1]
            File.open(log_path, 'a') do |f|
              f.puts "  no stem — leaf_continuous=#{leaf_continuous.length}"
            end
            create_continuous_square_border(border_entities, leaf_continuous, border_size, border_mat) if leaf_continuous.length >= 2
          end
        else
          # ── Single-stem mode (original behaviour) ──────────────────────────────
          stem_base = Geom::Point3d.new(0, eff_center_radius, 0)
          stem_top  = Geom::Point3d.new(0, eff_center_radius, eff_base_z)
          has_stem  = eff_base_z > 0.1.mm

          leaf_left_path = []
          left_edge_pts.each { |pt| leaf_left_path << pt unless leaf_left_path.last && pt.distance(leaf_left_path.last) < 0.001 }

          leaf_right_path = []
          right_edge_pts.each { |pt| leaf_right_path << pt unless leaf_right_path.last && pt.distance(leaf_right_path.last) < 0.001 }

          leaf_continuous = leaf_left_path + leaf_right_path.reverse[1..-1]
          puts "[LEAF #{k}] leaf_continuous=#{leaf_continuous.length} pts  first_vec_len=#{leaf_continuous.length > 1 ? leaf_continuous[0].distance(leaf_continuous[1]).to_s : 'n/a'}"
          create_square_border(border_entities, leaf_continuous, border_size, border_mat) if leaf_continuous.length >= 2

          if has_stem
            create_stem_border(border_entities, stem_base, stem_top, border_size, border_mat)
          end
        end
      end

      leaf_subgroup.transform!(rot_transform)
    end

    model.commit_operation

    # --- Print design summary ---
    summary_lines = ["=== Cityscape Leaves Summary ==="]
    summary_lines << "Leaves: #{count}  |  Arc: #{spread_angle}deg  |  Center dia: #{g['center_diameter']}mm"
    summary_lines << "Global: length=#{g['length']}mm  width=#{g['max_width']}mm  arch=#{g['curvature']}mm"
    summary_lines << "        stemZ=#{g['base_z']}mm  tipZ=#{g['tip_z']}mm  border=#{g['border_size']}mm"
    summary_lines << "        flat=#{g['is_flat']}  segments=#{g['segments']}"
    summary_lines << "Collision stagger: #{do_stagger ? 'ON' : 'OFF'}"
    if custom_per_leaf && leaf_overrides.length > 0
      summary_lines << "Per-leaf overrides active:"
      (0...count).each do |k|
        ls = leaf_settings[k]
        summary_lines << "  Leaf #{k+1}: len=#{ls['length']}mm w=#{ls['max_width']}mm arch=#{ls['curvature']}mm stemZ=#{ls['base_z']}mm tipZ=#{ls['tip_z']}mm"
      end
    end
    summary_lines << "================================"
    puts summary_lines.join("\n")

    summary_html = summary_lines.join("|NL|").gsub("'", "\\'")
    @dialog.execute_script("showSummary('#{summary_html}')") if @dialog && @dialog.visible?
  end

  # ── Border helpers ────────────────────────────────────────────────────────────
  def self.create_square_border(entities, path_pts, size, material)
    puts "[BORDER] create_square_border called: #{path_pts.length} raw pts, size=#{size}"

    clean_pts = [path_pts.first]
    path_pts.each { |pt| clean_pts << pt if pt.distance(clean_pts.last) > 0.001 }
    puts "[BORDER] after dedup: #{clean_pts.length} pts"

    if clean_pts.length < 2
      puts "[BORDER] ABORT: not enough points after dedup"
      return
    end

    start_pt  = clean_pts[0]
    next_pt   = clean_pts[1]
    first_vec = next_pt - start_pt
    puts "[BORDER] first_vec length=#{first_vec.length}"

    if first_vec.length < 0.0001
      puts "[BORDER] ABORT: first_vec too short"
      return
    end

    normal = first_vec.normalize
    up     = normal.parallel?(Z_AXIS) ? X_AXIS : Z_AXIS
    v1     = normal.cross(up).normalize
    v2     = normal.cross(v1).normalize
    half   = size / 2.0
    puts "[BORDER] half=#{half}  v1=#{v1}  v2=#{v2}"

    # Everything goes into one group so profile face and path edges
    # share the same entity context — required for followme to work.
    profile_group = entities.add_group
    pg = profile_group.entities
    puts "[BORDER] profile_group created: #{profile_group}"

    # Draw path edges inside the group
    curve_edges = []
    (0...clean_pts.length - 1).each do |i|
      e = pg.add_line(clean_pts[i], clean_pts[i + 1])
      curve_edges << e if e
    end
    puts "[BORDER] curve_edges drawn: #{curve_edges.length}"

    if curve_edges.empty?
      puts "[BORDER] ABORT: no curve edges created"
      profile_group.erase! rescue nil
      return
    end

    # Build square profile face inside the same group
    sq_pts = [
      start_pt + Geom::Vector3d.linear_combination( half, v1,  half, v2),
      start_pt + Geom::Vector3d.linear_combination(-half, v1,  half, v2),
      start_pt + Geom::Vector3d.linear_combination(-half, v1, -half, v2),
      start_pt + Geom::Vector3d.linear_combination( half, v1, -half, v2)
    ]
    puts "[BORDER] sq_pts: #{sq_pts.map{|p| "(#{p.x.round(2)},#{p.y.round(2)},#{p.z.round(2)})"}.join(' ')}"

    profile_face = pg.add_face(sq_pts)
    puts "[BORDER] profile_face=#{profile_face.class}"

    if profile_face.nil?
      puts "[BORDER] ABORT: profile_face is nil"
      profile_group.erase! rescue nil
      return
    end

    puts "[BORDER] calling followme on #{curve_edges.length} edges..."
    begin
      result = profile_face.followme(curve_edges)
      puts "[BORDER] followme returned: #{result.inspect}"
    rescue => e
      puts "[BORDER] followme EXCEPTION: #{e.message}"
    end

    puts "[BORDER] entities after followme: #{pg.length} items"

    # Apply material inside group — keep as solid, do not explode
    faces_found = 0
    pg.grep(Sketchup::Face).each do |item|
      faces_found += 1
      item.material      = material
      item.back_material = material
    end
    profile_group.name = "Leaf Border Tube"
    puts "[BORDER] applied material to #{faces_found} faces"
  end

  # Continuous border tube: square profile swept along path via followme.
  # Kept as a named solid group — NOT exploded.
  # Both open ends are capped so the result is watertight / 3D-printable.
  def self.create_continuous_square_border(entities, path_pts, size, material)
    log_path = File.join(File.dirname(__FILE__), 'double_stem_debug.log')

    clean_pts = [path_pts.first]
    path_pts.each { |pt| clean_pts << pt if pt.distance(clean_pts.last) > 0.001 }

    File.open(log_path, 'a') do |f|
      f.puts "  [CSB] input=#{path_pts.length} dedup=#{clean_pts.length} size=#{size.round(4)}"
    end

    return if clean_pts.length < 2

    border_group = entities.add_group
    border_group.name = "Border Tube"
    bg = border_group.entities

    curve_edges = []
    (0...clean_pts.length - 1).each do |i|
      e = bg.add_line(clean_pts[i], clean_pts[i + 1])
      curve_edges << e if e
    end

    return if curve_edges.empty?

    # ── Helper: compute profile square at a point along a direction ───────────
    make_sq = lambda do |pt, dir|
      n  = dir.normalize
      up = n.parallel?(Z_AXIS) ? X_AXIS : Z_AXIS
      a  = n.cross(up).normalize
      b  = n.cross(a).normalize
      h  = size / 2.0
      [
        pt + Geom::Vector3d.linear_combination( h, a,  h, b),
        pt + Geom::Vector3d.linear_combination(-h, a,  h, b),
        pt + Geom::Vector3d.linear_combination(-h, a, -h, b),
        pt + Geom::Vector3d.linear_combination( h, a, -h, b)
      ]
    end

    # Start profile
    start_vec = clean_pts[1] - clean_pts[0]
    return if start_vec.length < 0.0001

    start_sq     = make_sq.call(clean_pts.first, start_vec)
    profile_face = bg.add_face(start_sq)
    return unless profile_face

    begin
      profile_face.followme(curve_edges)
      File.open(log_path, 'a') { |f| f.puts "  [CSB] followme: SUCCESS" }
    rescue => e
      File.open(log_path, 'a') { |f| f.puts "  [CSB] followme ERROR: #{e.message}" }
      return
    end

    # ── Cap the far end to close the tube ────────────────────────────────────
    end_vec = clean_pts[-1] - clean_pts[-2]
    if end_vec.length > 0.0001
      end_sq = make_sq.call(clean_pts.last, end_vec)
      bg.add_face(end_sq) rescue nil
    end

    # ── Apply material ────────────────────────────────────────────────────────
    faces_found = 0
    bg.grep(Sketchup::Face).each do |f|
      faces_found += 1
      f.material      = material
      f.back_material = material
    end

    File.open(log_path, 'a') { |f| f.puts "  [CSB] faces=#{faces_found} solid=#{border_group.manifold? rescue 'n/a'}" }
  end

  # Stem border: square profile extruded along stem_base → stem_top (vertical).
  # Uses X_AXIS as the path direction reference since the stem is pure Z.
  def self.create_stem_border(entities, base_pt, top_pt, size, material)
    vec = top_pt - base_pt
    return if vec.length < 0.0001

    # For a vertical stem (Z direction), use X/Y as profile axes
    normal = vec.normalize
    v1 = normal.parallel?(X_AXIS) ? Y_AXIS : X_AXIS
    v2 = v1.cross(normal).normalize
    v1 = normal.cross(v2).normalize
    half = size / 2.0

    stem_group = entities.add_group
    sg = stem_group.entities

    path_edge = sg.add_line(base_pt, top_pt)
    return unless path_edge

    sq_pts = [
      base_pt + Geom::Vector3d.linear_combination( half, v1,  half, v2),
      base_pt + Geom::Vector3d.linear_combination(-half, v1,  half, v2),
      base_pt + Geom::Vector3d.linear_combination(-half, v1, -half, v2),
      base_pt + Geom::Vector3d.linear_combination( half, v1, -half, v2)
    ]

    profile_face = sg.add_face(sq_pts)
    return unless profile_face

    begin
      profile_face.followme([path_edge])
    rescue => e
      puts "[STEM] followme EXCEPTION: #{e.message}"
    end

    # Apply material inside group — keep as solid, do not explode
    sg.grep(Sketchup::Face).each do |item|
      item.material      = material
      item.back_material = material
    end
    stem_group.name = "Stem Tube"
  end

  # ── Leaf highlight ────────────────────────────────────────────────────────────
  def self.highlight_leaf(leaf_index)
    return unless @leaf_group && @leaf_group.valid?
    model = Sketchup.active_model
    model.selection.clear
    target_name = "Leaf #{leaf_index + 1}"
    @leaf_group.entities.each do |e|
      if e.is_a?(Sketchup::Group) && e.name.start_with?(target_name)
        model.selection.add(e)
        break
      end
    end
  end

  # ── Safe rendering option setter (from assembly-exporter pattern) ────────────
  def self.safe_set_ro(options, key, value)
    return unless options
    begin
      options[key] = value if options.keys.include?(key)
    rescue => e
      puts "LeafExport: Could not set '#{key}': #{e.message}"
    end
  end

  # ── Add dimension annotations for a given view ────────────────────────────────
  def self.leaf_add_dimensions(entities, bounds, view_name)
    dims = []
    min = bounds.min; max = bounds.max
    od  = [bounds.width, bounds.height, bounds.depth].max * 0.05
    case view_name
    when 'Front', 'Back'
      s = view_name == 'Front' ? -od : od
      d = entities.add_dimension_linear(
        Geom::Point3d.new(min.x, min.y, min.z),
        Geom::Point3d.new(max.x, min.y, min.z),
        Geom::Vector3d.new(0, s, 0)) rescue nil
      d.arrow_type = 0 if d; dims << d
      d = entities.add_dimension_linear(
        Geom::Point3d.new(min.x, min.y, min.z),
        Geom::Point3d.new(min.x, min.y, max.z),
        Geom::Vector3d.new(-od, 0, 0)) rescue nil
      d.arrow_type = 0 if d; dims << d
    when 'Left', 'Right'
      s = view_name == 'Left' ? -od : od
      d = entities.add_dimension_linear(
        Geom::Point3d.new(min.x, min.y, min.z),
        Geom::Point3d.new(min.x, max.y, min.z),
        Geom::Vector3d.new(s, 0, 0)) rescue nil
      d.arrow_type = 0 if d; dims << d
      d = entities.add_dimension_linear(
        Geom::Point3d.new(min.x, min.y, min.z),
        Geom::Point3d.new(min.x, min.y, max.z),
        Geom::Vector3d.new(0, s, 0)) rescue nil
      d.arrow_type = 0 if d; dims << d
    when 'Top', 'Bottom', 'Isometric'
      d = entities.add_dimension_linear(
        Geom::Point3d.new(min.x, min.y, min.z),
        Geom::Point3d.new(max.x, min.y, min.z),
        Geom::Vector3d.new(0, -od, 0)) rescue nil
      d.arrow_type = 0 if d; dims << d
      d = entities.add_dimension_linear(
        Geom::Point3d.new(min.x, min.y, min.z),
        Geom::Point3d.new(min.x, max.y, min.z),
        Geom::Vector3d.new(-od, 0, 0)) rescue nil
      d.arrow_type = 0 if d; dims << d
    end
    dims.compact
  end

  # ── Capture views using assembly-exporter isolation technique ─────────────────
  def self.capture_views_isolated(style: '1', add_dimensions: false,
                                   selected_views: nil, width: 1000, height: 750)
    require 'base64'
    return {} unless @leaf_group && @leaf_group.valid?

    selected_views ||= { 'Front'=>true,'Back'=>true,'Left'=>true,
                         'Right'=>true,'Top'=>true,'Isometric'=>true }

    model  = Sketchup.active_model
    view   = model.active_view
    camera = view.camera
    ro     = model.rendering_options
    entity = @leaf_group

    # Save originals
    orig_eye    = camera.eye
    orig_target = camera.target
    orig_up     = camera.up
    orig_rm     = ro['RenderMode']
    orig_tex    = ro['Texture']
    orig_ih     = ro['InactiveHidden']
    orig_inst   = ro['InstanceHidden']

    global_bounds = entity.bounds
    global_center = global_bounds.center

    # Open entity context — this is the key isolation step
    entity.locked = false rescue nil
    model.active_path = [entity]

    safe_set_ro(ro, 'InactiveHidden', true)
    safe_set_ro(ro, 'InstanceHidden', true)
    safe_set_ro(ro, 'DrawGround',  false)
    safe_set_ro(ro, 'DrawHorizon', false)
    safe_set_ro(ro, 'DrawSky',     false)
    view.invalidate

    # Local bounds for dimensions
    local_bounds = Geom::BoundingBox.new
    model.active_entities.each { |e| local_bounds.add(e.bounds) }

    directions = {
      'Front'     => [Geom::Vector3d.new(0, -1,  0),            Geom::Vector3d.new(0, 0, 1)],
      'Back'      => [Geom::Vector3d.new(0,  1,  0),            Geom::Vector3d.new(0, 0, 1)],
      'Left'      => [Geom::Vector3d.new(-1, 0,  0),            Geom::Vector3d.new(0, 0, 1)],
      'Right'     => [Geom::Vector3d.new(1,  0,  0),            Geom::Vector3d.new(0, 0, 1)],
      'Top'       => [Geom::Vector3d.new(0,  0,  1),            Geom::Vector3d.new(0, 1, 0)],
      'Bottom'    => [Geom::Vector3d.new(0,  0, -1),            Geom::Vector3d.new(0,-1, 0)],
      'Isometric' => [Geom::Vector3d.new(1, -1,  1).normalize,  Geom::Vector3d.new(0, 0, 1)]
    }

    imgs = {}
    directions.each do |name, (direction, up)|
      next unless selected_views[name]

      dim_entities = []
      if add_dimensions
        dim_entities = leaf_add_dimensions(model.active_entities, local_bounds, name)
      end

      size = [global_bounds.width, global_bounds.height, global_bounds.depth].max
      eye  = global_center.offset(direction, size * 3.5)
      camera.set(eye, global_center, up)

      if name == 'Isometric'
        camera.perspective = true
        camera.fov = 45.0
      else
        camera.perspective = false
        camera.height = case name
          when 'Top','Bottom'  then [global_bounds.width, global_bounds.height].max * 1.3
          when 'Left','Right'  then [global_bounds.height, global_bounds.depth].max * 1.3
          else                      [global_bounds.width, global_bounds.depth].max * 1.3
        end
      end

      case style.to_i
      when 0 then safe_set_ro(ro,'RenderMode',1); safe_set_ro(ro,'Texture',false)
      when 1 then safe_set_ro(ro,'RenderMode',2); safe_set_ro(ro,'Texture',false)
      when 2 then safe_set_ro(ro,'RenderMode',2); safe_set_ro(ro,'Texture',true)
      when 3 then safe_set_ro(ro,'RenderMode',0)
      end
      view.invalidate
      sleep(0.2)

      tmp = File.join(ENV['TEMP'] || Dir.tmpdir, "leafview_#{name}_#{Time.now.to_i}.png")
      view.write_image(tmp, width, height, true, 0.0)

      if File.exist?(tmp) && File.size(tmp) > 500
        imgs[name] = "data:image/png;base64,#{Base64.strict_encode64(File.binread(tmp))}"
        File.delete(tmp) rescue nil
      else
        puts "[LeafExport] WARN: #{name} not captured (file missing or empty)"
      end

      unless dim_entities.empty?
        dim_entities.each { |d| model.active_entities.erase_entities(d) rescue nil }
      end
    end

    # Restore
    model.active_path = nil rescue nil
    camera.set(orig_eye, orig_target, orig_up)
    safe_set_ro(ro, 'RenderMode',     orig_rm)
    safe_set_ro(ro, 'Texture',        orig_tex)
    safe_set_ro(ro, 'InactiveHidden', orig_ih)
    safe_set_ro(ro, 'InstanceHidden', orig_inst)
    safe_set_ro(ro, 'DrawGround',  true)
    safe_set_ro(ro, 'DrawHorizon', true)
    safe_set_ro(ro, 'DrawSky',     true)
    view.invalidate

    puts "[LeafExport] captured #{imgs.length}/#{selected_views.count{|_,v|v}} views: #{imgs.keys.join(', ')}"
    imgs
  rescue => e
    puts "[LeafExport] FATAL: #{e.message}\n#{e.backtrace.first(4).join("\n")}"
    model.active_path = nil rescue nil
    {}
  end

  # ── Export options dialog → capture → generate HTML ───────────────────────────
  def self.export_drawing_sheet(params)
    # Show options dialog first, then do the capture and HTML generation
    opts_dialog = UI::HtmlDialog.new({
      dialog_title: 'Export Drawing Sheet — Options',
      preferences_key: 'com.sketchup.leaf_export_opts',
      scrollable: false, resizable: false,
      width: 360, height: 460,
      style: UI::HtmlDialog::STYLE_DIALOG
    })

    opts_html = <<-OHTML
<!DOCTYPE html><html><head><style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Segoe UI',sans-serif;background:#1a1a1a;color:#ddd;padding:14px;font-size:12px}
h3{font-size:11px;font-weight:700;color:#c8950a;text-transform:uppercase;letter-spacing:1px;margin:12px 0 6px 0;border-bottom:1px solid #333;padding-bottom:4px}
.opt{display:flex;align-items:center;gap:8px;margin:6px 0 6px 8px}
.opt input{accent-color:#c8950a;width:13px;height:13px}
.opt label{cursor:pointer;color:#ccc}
.row{display:flex;gap:8px;margin-top:16px}
.btn{flex:1;padding:8px;font-size:12px;font-weight:700;border:none;border-radius:4px;cursor:pointer}
.go{background:#c8950a;color:#1a1a1a}.go:hover{background:#e0a80c}
.cancel{background:#333;color:#aaa;border:1px solid #444}.cancel:hover{background:#444}
</style></head><body>
<h3>Render Style</h3>
<div class="opt"><input type="radio" name="style" id="s0" value="0" checked><label for="s0">Hidden Line</label></div>
<div class="opt"><input type="radio" name="style" id="s1" value="1"><label for="s1">Shaded</label></div>
<div class="opt"><input type="radio" name="style" id="s2" value="2"><label for="s2">Shaded with Textures</label></div>
<div class="opt"><input type="radio" name="style" id="s3" value="3"><label for="s3">Wireframe</label></div>

<h3>Views</h3>
<div class="opt"><input type="checkbox" id="vFront" checked><label for="vFront">Front</label></div>
<div class="opt"><input type="checkbox" id="vBack"  checked><label for="vBack">Back</label></div>
<div class="opt"><input type="checkbox" id="vLeft"  checked><label for="vLeft">Left</label></div>
<div class="opt"><input type="checkbox" id="vRight" checked><label for="vRight">Right</label></div>
<div class="opt"><input type="checkbox" id="vTop"   checked><label for="vTop">Top</label></div>
<div class="opt"><input type="checkbox" id="vBottom"><label for="vBottom">Bottom</label></div>
<div class="opt"><input type="checkbox" id="vIso"   checked><label for="vIso">Isometric</label></div>

<h3>Options</h3>
<div class="opt"><input type="checkbox" id="dims"><label for="dims">Add Dimensions</label></div>

<div class="row">
  <button class="btn go" onclick="go()">Export</button>
  <button class="btn cancel" onclick="sketchup.cancel()">Cancel</button>
</div>
<script>
function go(){
  var style=document.querySelector('input[name=style]:checked').value;
  var views={Front:vFront.checked,Back:vBack.checked,Left:vLeft.checked,
              Right:vRight.checked,Top:vTop.checked,Bottom:vBottom.checked,Isometric:vIso.checked};
  var dims=document.getElementById('dims').checked;
  sketchup.doExport(JSON.stringify({style:style,views:views,dims:dims}));
}
['vFront','vBack','vLeft','vRight','vTop','vBottom','vIso'].forEach(function(id){
  window[id]=document.getElementById(id);
});
</script></body></html>
    OHTML

    opts_dialog.set_html(opts_html)

    opts_dialog.add_action_callback('cancel') { |_| opts_dialog.close }

    opts_dialog.add_action_callback('doExport') do |_, raw|
      opts_dialog.close
      begin
        opts = JSON.parse(raw)
        UI.start_timer(0.3, false) do
          do_export_drawing_sheet(params, opts['style'], opts['views'], opts['dims'])
        end
      rescue => e
        puts "Export options error: #{e.message}"
      end
    end

    opts_dialog.show
  end

  def self.do_export_drawing_sheet(params, style, selected_views, add_dimensions)
    require 'base64'
    count        = params['count'].to_i
    spread_angle = params['spread_angle'].to_f
    g = {
      'center_diameter' => params['center_diameter'].to_f,
      'length'          => params['length'].to_f,
      'max_width'       => params['max_width'].to_f,
      'curvature'       => params['curvature'].to_f,
      'base_z'          => params['base_z'].to_f,
      'tip_z'           => params['tip_z'].to_f,
      'border_size'     => params['border_size'].to_f,
      'segments'        => params['segments'].to_i,
      'is_flat'         => params['is_flat'],
      'avoid_collision' => params['avoid_collision']
    }
    custom_per_leaf = params['custom_per_leaf']
    leaf_overrides  = params['leaves'] || []

    leaf_settings = (0...count).map do |k|
      ov = (custom_per_leaf && leaf_overrides[k]) ? leaf_overrides[k] : {}
      {
        'length'      => (ov['length']      || g['length']).to_f,
        'max_width'   => (ov['max_width']   || g['max_width']).to_f,
        'curvature'   => (ov['curvature']   || g['curvature']).to_f,
        'base_z'      => (ov['base_z']      || g['base_z']).to_f,
        'tip_z'       => (ov['tip_z']       || g['tip_z']).to_f,
        'border_size' => (ov['border_size'] || g['border_size']).to_f,
        'center_diameter' => (ov['center_diameter'] || g['center_diameter']).to_f
      }
    end

    # ── Capture views ─────────────────────────────────────────────────────
    imgs = capture_views_isolated(
      style: style.to_s,
      add_dimensions: add_dimensions,
      selected_views: selected_views,
      width: 1000, height: 750
    )

    style_names = { '0'=>'Hidden Line','1'=>'Shaded','2'=>'Shaded with Textures','3'=>'Wireframe' }
    style_label = style_names[style.to_s] || 'Shaded'

    # ── Build views grid HTML ─────────────────────────────────────────────
    view_order = ['Front','Back','Left','Right','Top','Bottom','Isometric']
    captured   = view_order.select { |n| imgs[n] }
    views_html = captured.map do |name|
      idx = captured.index(name)
      "<div class='view-box'>
        <div class='view-label'>#{name}</div>
        <div class='view-inner'><img src='#{imgs[name]}' onclick='openLightbox(#{idx})' title='Click to enlarge'></div>
      </div>"
    end.join("\n")

    lb_srcs   = captured.map { |n| "\"#{imgs[n]}\"" }.join(',')
    lb_labels = captured.map { |n| "\"#{n}\"" }.join(',')

    # ── Spec table ────────────────────────────────────────────────────────
    table_rows = (0...count).map do |k|
      ls   = leaf_settings[k]
      tier = k.odd? && g['avoid_collision'] ? 'T2' : 'T1'
      "<tr><td>Leaf #{k+1}</td><td>#{tier}</td>" \
      "<td>#{ls['length'].round(0)}</td><td>#{ls['max_width'].round(0)}</td>" \
      "<td>#{ls['curvature'].round(0)}</td><td>#{ls['base_z'].round(0)}</td>" \
      "<td>#{ls['tip_z'].round(0)}</td><td>#{ls['border_size'].round(0)}</td></tr>"
    end.join("\n")

    timestamp   = Time.now.strftime('%Y-%m-%d %H:%M')
    preset_name = params['_preset_name'] || 'Unnamed'
    cols        = [captured.length, 3].min
    cols        = 2 if captured.length <= 2

    html = <<~HTML
<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<title>Cityscape Leaf — Production Sheet</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Segoe UI',Arial,sans-serif;background:#1a1a1a;color:#ddd;font-size:12px}
.page{max-width:1400px;margin:0 auto;padding:20px}
.header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #c8950a;padding-bottom:10px;margin-bottom:18px}
.header h1{font-size:22px;font-weight:900;color:#c8950a;letter-spacing:1px}
.header .meta{font-size:10px;color:#888;text-align:right;line-height:1.8}
.stitle{font-size:10px;font-weight:700;color:#c8950a;text-transform:uppercase;letter-spacing:1.5px;margin:0 0 8px 0;padding-bottom:4px;border-bottom:1px solid #333}
.gbox{background:#222;border:1px solid #333;border-radius:6px;padding:10px 14px;margin-bottom:18px;display:flex;flex-wrap:wrap;gap:6px 20px}
.gbox .kv{display:flex;gap:5px;font-size:11px}.gbox .k{color:#666}.gbox .v{font-weight:700;color:#ddd}
.views-grid{display:grid;grid-template-columns:repeat(#{cols},1fr);gap:10px;margin-bottom:18px}
.view-box{background:#111;border:1px solid #333;border-radius:6px;overflow:hidden;position:relative}
.view-label{position:absolute;top:6px;left:8px;font-size:9px;font-weight:700;color:#c8950a;text-transform:uppercase;z-index:2;background:rgba(0,0,0,0.65);padding:2px 7px;border-radius:3px}
.view-inner{height:260px;display:flex;align-items:center;justify-content:center;overflow:hidden}
.view-inner img{width:100%;height:100%;object-fit:contain;cursor:zoom-in;transition:transform .15s}.view-inner img:hover{transform:scale(1.02)}
table{width:100%;border-collapse:collapse;font-size:11px;margin-bottom:18px}
th{background:#c8950a;color:#1a1a1a;padding:6px 10px;text-align:center;font-weight:700}
td{padding:5px 10px;border-bottom:1px solid #2a2a2a;text-align:center;color:#ccc}
tr:nth-child(even) td{background:#1e1e1e}
#lightbox{display:none;position:fixed;inset:0;background:rgba(0,0,0,.95);z-index:9999;flex-direction:column;align-items:center;justify-content:center}
#lightbox.open{display:flex}
#lightbox img{max-width:92vw;max-height:84vh;object-fit:contain;border-radius:4px}
.lb-bar{display:flex;align-items:center;gap:16px;margin-top:12px}
.lb-btn{background:#333;color:#c8950a;border:1px solid #555;border-radius:4px;padding:5px 14px;cursor:pointer;font-size:13px;font-weight:700}.lb-btn:hover{background:#c8950a;color:#1a1a1a}
.lb-lbl{color:#888;font-size:11px;min-width:80px;text-align:center}
.lb-close{position:fixed;top:14px;right:20px;font-size:26px;color:#c8950a;cursor:pointer;font-weight:900;background:rgba(0,0,0,.5);padding:4px 10px;border-radius:4px}
.footer{font-size:9px;color:#555;text-align:right;padding-top:10px;border-top:1px solid #2a2a2a}
</style></head><body>
<div class="page">
  <div class="header">
    <div><h1>CITYSCAPE LEAF CLUSTER</h1>
    <div style="font-size:11px;color:#666;margin-top:3px">Production Drawing Sheet &mdash; #{style_label}#{add_dimensions ? ' + Dimensions' : ''}</div></div>
    <div class="meta">Preset: <strong style="color:#c8950a">#{preset_name}</strong><br>
    Generated: #{timestamp}<br>
    Leaves: #{count} &nbsp;|&nbsp; Arc: #{spread_angle}&deg; &nbsp;|&nbsp; Center &Oslash;: #{g['center_diameter'].round(0)}mm</div>
  </div>

  <div class="stitle">Global Parameters</div>
  <div class="gbox">
    <div class="kv"><span class="k">Center Dia:</span><span class="v">#{g['center_diameter'].round(0)} mm</span></div>
    <div class="kv"><span class="k">Count:</span><span class="v">#{count}</span></div>
    <div class="kv"><span class="k">Arc:</span><span class="v">#{spread_angle}&deg;</span></div>
    <div class="kv"><span class="k">Length:</span><span class="v">#{g['length'].round(0)} mm</span></div>
    <div class="kv"><span class="k">Max Width:</span><span class="v">#{g['max_width'].round(0)} mm</span></div>
    <div class="kv"><span class="k">Arch H:</span><span class="v">#{g['curvature'].round(0)} mm</span></div>
    <div class="kv"><span class="k">Stem Z:</span><span class="v">#{g['base_z'].round(0)} mm</span></div>
    <div class="kv"><span class="k">Tip Z:</span><span class="v">#{g['tip_z'].round(0)} mm</span></div>
    <div class="kv"><span class="k">Border:</span><span class="v">#{g['border_size'].round(0)} mm</span></div>
    <div class="kv"><span class="k">Stagger:</span><span class="v">#{g['avoid_collision'] ? 'ON' : 'OFF'}</span></div>
  </div>

  <div class="stitle">Standard Views &nbsp;<span style="font-weight:400;color:#555;font-size:9px;text-transform:none;letter-spacing:0">click to enlarge &nbsp;|&nbsp; arrow keys to cycle</span></div>
  <div class="views-grid">#{views_html}</div>

  <div class="stitle">Per-Leaf Specification</div>
  <table><thead><tr>
    <th>Leaf</th><th>Tier</th><th>Length (mm)</th><th>Max Width (mm)</th>
    <th>Arch H (mm)</th><th>Stem Z (mm)</th><th>Tip Z (mm)</th><th>Border (mm)</th>
  </tr></thead><tbody>#{table_rows}</tbody></table>

  <div class="footer">Cityscape Leaf Generator &nbsp;&middot;&nbsp; SketchUp Extension &nbsp;&middot;&nbsp; #{timestamp}</div>
</div>

<div id="lightbox" onclick="closeLightboxBg(event)">
  <div class="lb-close" onclick="closeLightbox()">&#x2715;</div>
  <img id="lb_img" src="">
  <div class="lb-bar">
    <button class="lb-btn" onclick="lbNav(-1)">&#8592; Prev</button>
    <span class="lb-lbl" id="lb_lbl"></span>
    <button class="lb-btn" onclick="lbNav(1)">Next &#8594;</button>
  </div>
</div>
<script>
var SRCS=[#{lb_srcs}], LBLS=[#{lb_labels}], lbI=0;
function openLightbox(i){lbI=i;lbShow();document.getElementById('lightbox').classList.add('open');}
function lbShow(){document.getElementById('lb_img').src=SRCS[lbI]||'';document.getElementById('lb_lbl').textContent=LBLS[lbI]||'';}
function lbNav(d){lbI=(lbI+d+SRCS.length)%SRCS.length;lbShow();}
function closeLightbox(){document.getElementById('lightbox').classList.remove('open');}
function closeLightboxBg(e){if(e.target===document.getElementById('lightbox'))closeLightbox();}
document.addEventListener('keydown',function(e){
  if(!document.getElementById('lightbox').classList.contains('open'))return;
  if(e.key==='Escape')closeLightbox();
  else if(e.key==='ArrowRight')lbNav(1);
  else if(e.key==='ArrowLeft')lbNav(-1);
});
</script></body></html>
    HTML

    out_dir   = File.join(File.dirname(__FILE__), 'exports')
    FileUtils.mkdir_p(out_dir)
    safe_name = preset_name.gsub(/[^A-Za-z0-9_\-]/, '_')
    filename  = "LeafSheet_#{safe_name}_#{Time.now.strftime('%Y%m%d_%H%M%S')}.html"
    out_path  = File.join(out_dir, filename)
    File.write(out_path, html)

    if RbConfig::CONFIG['host_os'] =~ /mswin|mingw|cygwin/i
      system("start \"\" \"#{out_path.gsub('/', '\\')}\"")
    elsif RbConfig::CONFIG['host_os'] =~ /darwin/i
      system("open \"#{out_path}\"")
    else
      system("xdg-open \"#{out_path}\"")
    end

    out_path
  end

  # ── Dialog ────────────────────────────────────────────────────────────────────
  def self.show_dialog
    if @dialog && @dialog.visible?
      @dialog.bring_to_front
      return
    end

    # Reset the group reference — next slider move will create a fresh group
    # instead of updating whatever was built in a previous session.
    @leaf_group = nil

    options = {
      dialog_title: "Cityscape Leaves Script",
      preferences_key: "com.sketchup.leaf_generator",
      scrollable: true,
      resizable: true,
      width: 390,
      height: 880,
      style: UI::HtmlDialog::STYLE_DIALOG
    }

    @dialog = UI::HtmlDialog.new(options)

    html = <<-HTML
<!DOCTYPE html>
<html>
<head>
<style>
  * { box-sizing: border-box; }
  body { font-family: Segoe UI, sans-serif; padding: 10px; background: #1a1a1a; color: #ddd; margin: 0; font-size: 12px; }
  h1 { font-size: 13px; font-weight: 700; color: #1a1a1a; margin: 0 0 10px 0; padding: 8px 10px; background: #c8950a; border-radius: 4px; letter-spacing: 0.5px; }
  .section-title { font-size: 10px; font-weight: 700; color: #888; text-transform: uppercase; letter-spacing: 1px; margin: 10px 0 6px 0; }
  .control { margin-bottom: 8px; }
  .control .ctrl-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 2px; }
  .control .lname { color: #ccc; flex: 1; }
  .ctrl-num { width: 68px; background: #2a2a2a; color: #d4a017; border: 1px solid #444; border-radius: 3px; padding: 1px 4px; font-size: 11px; font-weight: 700; text-align: right; }
  .ctrl-num:focus { outline: none; border-color: #c8950a; }
  .ctrl-unit { color: #666; font-size: 10px; margin-left: 2px; min-width: 16px; }
  input[type=range] { width: 100%; height: 4px; accent-color: #c8950a; }
  hr { border: 0; border-top: 1px solid #333; margin: 10px 0; }
  .toggle-row { display: flex; align-items: center; gap: 8px; margin: 8px 0; padding: 6px 8px; background: #242424; border-radius: 4px; }
  .toggle-row label { color: #ccc; cursor: pointer; flex: 1; margin: 0; }
  input[type=checkbox] { accent-color: #c8950a; width: 14px; height: 14px; cursor: pointer; }
  .leaf-tabs { display: none; margin-top: 6px; }
  .leaf-tabs.active { display: block; }
  .tab-bar { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 8px; }
  .tab-btn { padding: 3px 8px; font-size: 11px; background: #333; color: #aaa; border: 1px solid #444; border-radius: 3px; cursor: pointer; }
  .tab-btn.active { background: #c8950a; color: #1a1a1a; border-color: #c8950a; font-weight: 700; }
  .leaf-panel { display: none; background: #222; border-radius: 4px; padding: 8px; border: 1px solid #333; }
  .leaf-panel.active { display: block; }
  .reset-btn { font-size: 10px; padding: 2px 6px; background: #3a3a3a; color: #aaa; border: none; border-radius: 3px; cursor: pointer; float: right; }
  /* ── Presets ── */
  #preset_section { background: #1e1e1e; border: 1px solid #3a3a3a; border-radius: 5px; padding: 8px 10px; margin-bottom: 10px; }
  #preset_section .section-title { margin-top: 0; }
  .preset-row { display: flex; gap: 5px; align-items: center; margin-top: 5px; }
  select#preset_list { flex: 1; background: #2a2a2a; color: #ddd; border: 1px solid #444; border-radius: 3px; padding: 3px 5px; font-size: 11px; }
  .pbtn { padding: 3px 9px; font-size: 11px; border: none; border-radius: 3px; cursor: pointer; font-weight: 600; white-space: nowrap; }
  .pbtn.gold   { background: #c8950a; color: #1a1a1a; }
  .pbtn.dark   { background: #333; color: #ccc; border: 1px solid #444; }
  .pbtn.danger { background: #6b1a1a; color: #f99; border: 1px solid #a33; }
  .preset-name-row { display: flex; gap: 5px; margin-top: 5px; }
  input#preset_name { flex: 1; background: #2a2a2a; color: #ddd; border: 1px solid #444; border-radius: 3px; padding: 3px 6px; font-size: 11px; }
  /* ── Summary ── */
  #summary_panel { display: none; margin-top: 10px; background: #111; border: 1px solid #444; border-radius: 4px; padding: 8px; }
  #summary_panel.visible { display: block; }
  #summary_text { font-size: 10px; color: #c8950a; font-family: monospace; white-space: pre; line-height: 1.5; }
  .param-separator { border-top: 1px solid #2e2e2e; margin: 8px 0 10px 0; }
  .apply-global-btn { font-size: 9px; padding: 1px 5px; background: #2a3a1a; color: #8bc34a; border: 1px solid #4a6a2a; border-radius: 3px; cursor: pointer; margin-left: 4px; white-space: nowrap; flex-shrink: 0; }
  .apply-global-btn:hover { background: #3a5a22; color: #aef060; }
  .apply-global-btn::before { content: ">> "; }
</style>
</head>
<body>
  <h1>Cityscape Leaves Script</h1>

  <!-- ── Presets ── -->
  <div id="preset_section">
    <div class="section-title">Presets</div>
    <div class="preset-name-row">
      <input type="text" id="preset_name" placeholder="Preset name…">
      <button class="pbtn gold" onclick="savePreset()">Save</button>
    </div>
    <div class="preset-row">
      <select id="preset_list" size="1"><option value="">— select —</option></select>
      <button class="pbtn dark"   onclick="loadPreset()">Load</button>
      <button class="pbtn dark"   onclick="renamePreset()">Rename</button>
      <button class="pbtn danger" onclick="deletePreset()">Delete</button>
    </div>
  </div>

  <div class="section-title">Array Settings</div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Leaf Count</span>
      <input type="number" class="ctrl-num" id="count_num" min="1" max="99" value="3" onchange="numChanged('count','count_num','')">
      <span class="ctrl-unit"></span>
    </div>
    <input type="range" id="count" min="1" max="12" value="3" oninput="sliderChanged('count','count_num',''); onCountChange();">
  </div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Center Diameter</span>
      <input type="number" class="ctrl-num" id="center_diameter_num" min="0" max="99999" value="80" onchange="numChanged('center_diameter','center_diameter_num','mm')">
      <span class="ctrl-unit">mm</span>
    </div>
    <input type="range" id="center_diameter" min="0" max="2000" step="5" value="80" oninput="sliderChanged('center_diameter','center_diameter_num','mm')">
  </div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Array Arc Angle</span>
      <input type="number" class="ctrl-num" id="spread_angle_num" min="1" max="360" value="180" onchange="numChanged('spread_angle','spread_angle_num','deg')">
      <span class="ctrl-unit">deg</span>
    </div>
    <input type="range" id="spread_angle" min="30" max="360" step="10" value="180" oninput="sliderChanged('spread_angle','spread_angle_num','deg')">
  </div>

  <hr>
  <div class="section-title">Leaf Shape (Global)</div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Center Diameter</span>
      <input type="number" class="ctrl-num" id="center_diameter_num" min="0" max="99999" value="80" onchange="numChanged('center_diameter','center_diameter_num','mm')">
      <span class="ctrl-unit">mm</span>
    </div>
    <input type="range" id="center_diameter" min="0" max="2000" step="5" value="80" oninput="sliderChanged('center_diameter','center_diameter_num','mm')">
  </div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Stem Height (Base Z)</span>
      <input type="number" class="ctrl-num" id="base_z_num" min="0" max="999999" value="6000" onchange="numChanged('base_z','base_z_num','mm')">
      <span class="ctrl-unit">mm</span>
    </div>
    <input type="range" id="base_z" min="0" max="20000" step="10" value="6000" oninput="sliderChanged('base_z','base_z_num','mm')">
  </div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Tip Elevation Z</span>
      <input type="number" class="ctrl-num" id="tip_z_num" min="-999999" max="999999" value="6000" onchange="numChanged('tip_z','tip_z_num','mm')">
      <span class="ctrl-unit">mm</span>
    </div>
    <input type="range" id="tip_z" min="-5000" max="20000" step="10" value="6000" oninput="sliderChanged('tip_z','tip_z_num','mm')">
  </div>
  <div class="param-separator"></div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Leaf Length</span>
      <input type="number" class="ctrl-num" id="length_num" min="0" max="999999" value="1000" onchange="numChanged('length','length_num','mm')">
      <span class="ctrl-unit">mm</span>
    </div>
    <input type="range" id="length" min="50" max="10000" step="10" value="1000" oninput="sliderChanged('length','length_num','mm')">
  </div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Max Width</span>
      <input type="number" class="ctrl-num" id="max_width_num" min="0" max="999999" value="250" onchange="numChanged('max_width','max_width_num','mm')">
      <span class="ctrl-unit">mm</span>
    </div>
    <input type="range" id="max_width" min="10" max="5000" step="5" value="250" oninput="sliderChanged('max_width','max_width_num','mm')">
  </div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Arch Height</span>
      <input type="number" class="ctrl-num" id="curvature_num" min="-999999" max="999999" value="300" onchange="numChanged('curvature','curvature_num','mm')">
      <span class="ctrl-unit">mm</span>
    </div>
    <input type="range" id="curvature" min="0" max="5000" step="10" value="300" oninput="sliderChanged('curvature','curvature_num','mm')">
  </div>
  <div class="param-separator"></div>
  <div class="control" id="cupping_container">
    <div class="ctrl-header"><span class="lname">Cross Cupping</span>
      <input type="number" class="ctrl-num" id="cupping_num" min="0" max="999999" value="0" onchange="numChanged('cupping','cupping_num','mm')">
      <span class="ctrl-unit">mm</span>
    </div>
    <input type="range" id="cupping" min="0" max="1000" step="5" value="0" oninput="sliderChanged('cupping','cupping_num','mm')">
  </div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Border Profile Size</span>
      <input type="number" class="ctrl-num" id="border_size_num" min="0" max="99999" value="12" onchange="numChanged('border_size','border_size_num','mm')">
      <span class="ctrl-unit">mm</span>
    </div>
    <input type="range" id="border_size" min="0" max="500" step="1" value="12" oninput="sliderChanged('border_size','border_size_num','mm')">
  </div>
  <div class="control">
    <div class="ctrl-header"><span class="lname">Mesh Segments</span>
      <input type="number" class="ctrl-num" id="segments_num" min="2" max="200" value="40" onchange="numChanged('segments','segments_num','')">
      <span class="ctrl-unit"></span>
    </div>
    <input type="range" id="segments" min="10" max="80" value="40" oninput="sliderChanged('segments','segments_num','')">
  </div>

  <hr>
  <div class="section-title">Options</div>
  <div class="toggle-row">
    <input type="checkbox" id="is_flat" checked onchange="toggleFlat()">
    <label for="is_flat">Flat Surface (no cupping)</label>
  </div>
  <div class="toggle-row">
    <input type="checkbox" id="avoid_collision" onchange="update()">
    <label for="avoid_collision">Avoid Leaf Collision (stagger tiers)</label>
  </div>
  <div class="toggle-row">
    <input type="checkbox" id="double_stem" onchange="toggleDoubleStem()">
    <label for="double_stem">Double Stem</label>
  </div>
  <div id="stem_spacing_container" style="display:none;">
    <div class="control" style="margin-top:4px;">
      <div class="ctrl-header"><span class="lname">Stem-to-Stem Spacing</span>
        <input type="number" class="ctrl-num" id="stem_spacing_num" min="1" max="99999" value="80" onchange="numChanged('stem_spacing','stem_spacing_num','mm')">
        <span class="ctrl-unit">mm</span>
      </div>
      <input type="range" id="stem_spacing" min="5" max="3000" step="5" value="80" oninput="sliderChanged('stem_spacing','stem_spacing_num','mm')">
    </div>
  </div>
  <div class="toggle-row">
    <input type="checkbox" id="custom_per_leaf" onchange="toggleCustomPerLeaf()">
    <label for="custom_per_leaf">Custom Settings Per Leaf</label>
  </div>

  <div id="leaf_tabs_container" class="leaf-tabs">
    <div class="section-title">Per-Leaf Overrides</div>
    <div class="tab-bar" id="tab_bar"></div>
    <div id="leaf_panels"></div>
  </div>

  <div id="summary_panel">
    <div class="section-title">Design Summary</div>
    <div id="summary_text"></div>
  </div>

  <div style="margin-top:10px;">
    <button class="pbtn gold" style="width:100%;padding:7px;" onclick="exportDrawing()">Export Production Drawing Sheet</button>
  </div>

<script>
  var LEAF_FIELDS = [
    { id: 'center_diameter', label: 'Center Diameter',      min:0,      max:2000,  step:5,  unit:'mm', def:80   },
    { id: 'base_z',          label: 'Stem Height (Base Z)', min:0,      max:20000, step:10, unit:'mm', def:6000 },
    { id: 'tip_z',           label: 'Tip Elevation Z',      min:-5000,  max:20000, step:10, unit:'mm', def:6000 },
    { sep: true },
    { id: 'length',          label: 'Leaf Length',          min:50,     max:10000, step:10, unit:'mm', def:1000 },
    { id: 'max_width',       label: 'Max Width',            min:10,     max:5000,  step:5,  unit:'mm', def:250  },
    { id: 'curvature',       label: 'Arch Height',          min:0,      max:5000,  step:10, unit:'mm', def:300  },
    { sep: true },
    { id: 'cupping',         label: 'Cross Cupping',        min:0,      max:1000,  step:5,  unit:'mm', def:0    },
    { id: 'border_size',     label: 'Border Profile Size',  min:0,      max:500,   step:1,  unit:'mm', def:12   },
    { id: 'segments',        label: 'Mesh Segments',        min:10,     max:80,    step:1,  unit:'',   def:40   }
  ];

  var currentTab = 0;

  /* ── Preset UI helpers ───────────────────────────────────────────────── */
  function refreshPresetList(selectedName) {
    sketchup.listPresets(selectedName || '');
  }

  function populatePresetList(payload) {
    var names = payload.names;
    var selectedName = payload.selected || '';
    var sel = document.getElementById('preset_list');
    sel.innerHTML = '<option value="">— select —</option>';
    names.forEach(function(n) {
      var opt = document.createElement('option');
      opt.value = n; opt.textContent = n;
      if (n === selectedName) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function savePreset() {
    var name = document.getElementById('preset_name').value.trim();
    if (!name) { alert('Enter a preset name first.'); return; }
    sketchup.savePreset(JSON.stringify({ name: name, params: collectParams() }));
  }

  function loadPreset() {
    var name = document.getElementById('preset_list').value;
    if (!name) { alert('Select a preset first.'); return; }
    sketchup.loadPreset(name);
  }

  function deletePreset() {
    var name = document.getElementById('preset_list').value;
    if (!name) { alert('Select a preset first.'); return; }
    if (!confirm('Delete preset "' + name + '"?')) return;
    sketchup.deletePreset(name);
  }

  function renamePreset() {
    var oldName = document.getElementById('preset_list').value;
    if (!oldName) { alert('Select a preset first.'); return; }
    var newName = document.getElementById('preset_name').value.trim();
    if (!newName) { alert('Enter the new name in the name field first.'); return; }
    sketchup.renamePreset(JSON.stringify({ oldName: oldName, newName: newName }));
  }

  /* Called by Ruby after preset load: receives a plain JS object (not a JSON string) */
  function applyParams(p) {
    var simple = ['count','center_diameter','spread_angle','base_z','tip_z',
                  'length','max_width','curvature','cupping','border_size','segments','stem_spacing'];
    simple.forEach(function(k) {
      if (p[k] !== undefined) {
        var sl  = document.getElementById(k);
        var num = document.getElementById(k + '_num');
        if (sl)  sl.value  = p[k];
        if (num) num.value = p[k];
      }
    });
    if (p['is_flat']         !== undefined) document.getElementById('is_flat').checked         = p['is_flat'];
    if (p['avoid_collision'] !== undefined) document.getElementById('avoid_collision').checked = p['avoid_collision'];
    if (p['double_stem']     !== undefined) { document.getElementById('double_stem').checked   = p['double_stem']; toggleDoubleStem(); }
    if (p['custom_per_leaf'] !== undefined) document.getElementById('custom_per_leaf').checked = p['custom_per_leaf'];

    // Rebuild per-leaf panels if needed
    if (p['custom_per_leaf']) {
      buildLeafPanels(parseInt(p['count'] || 3));
      document.getElementById('leaf_tabs_container').classList.add('active');
      if (p['leaves'] && Array.isArray(p['leaves'])) {
        p['leaves'].forEach(function(ov, idx) {
          LEAF_FIELDS.forEach(function(f) {
            if (f.sep) return;
            if (ov[f.id] !== undefined) {
              var sl  = document.getElementById('L' + idx + '_' + f.id);
              var num = document.getElementById('L' + idx + '_' + f.id + '_num');
              if (sl)  sl.value  = ov[f.id];
              if (num) num.value = ov[f.id];
            }
          });
        });
      }
    }

    // Refresh value labels and trigger real-time rebuild
    update();
  }

  /* ── Summary ─────────────────────────────────────────────────────────── */
  function showSummary(text) {
    var panel = document.getElementById('summary_panel');
    var el    = document.getElementById('summary_text');
    el.textContent = text.split('|NL|').join(String.fromCharCode(10));
    panel.classList.add('visible');
  }

  /* ── Per-leaf panels ─────────────────────────────────────────────────── */
  function buildLeafPanels(count) {
    var bar    = document.getElementById('tab_bar');
    var panels = document.getElementById('leaf_panels');
    bar.innerHTML = '';
    panels.innerHTML = '';
    for (var i = 0; i < count; i++) {
      (function(idx) {
        var btn = document.createElement('button');
        btn.className = 'tab-btn' + (idx === currentTab ? ' active' : '');
        btn.textContent = 'Leaf ' + (idx + 1);
        btn.onclick = function() { switchTab(idx); };
        bar.appendChild(btn);

        var panel = document.createElement('div');
        panel.id = 'leaf_panel_' + idx;
        panel.className = 'leaf-panel' + (idx === currentTab ? ' active' : '');

        var resetBtn = document.createElement('button');
        resetBtn.className = 'reset-btn';
        resetBtn.textContent = 'Reset to global';
        resetBtn.onclick = function() { resetLeafPanel(idx); };
        panel.appendChild(resetBtn);

        LEAF_FIELDS.forEach(function(f) {
          if (f.sep) {
            var sep = document.createElement('div');
            sep.className = 'param-separator';
            panel.appendChild(sep);
            return;
          }
          var wrap  = document.createElement('div');
          wrap.className = 'control';
          var sid   = 'L' + idx + '_' + f.id;
          var nid   = sid + '_num';
          // header row: label + apply-to-global btn + number input + unit
          var hdr = document.createElement('div');
          hdr.className = 'ctrl-header';
          hdr.innerHTML = '<span class="lname">' + f.label + '</span>'
            + '<button class="apply-global-btn" title="Apply this value to all leaves">all</button>'
            + '<input type="number" class="ctrl-num" id="' + nid + '" min="' + f.min
            + '" max="999999" value="' + f.def + '">'
            + '<span class="ctrl-unit">' + f.unit + '</span>';
          wrap.appendChild(hdr);
          // wire up apply-to-all button safely (avoids quoting issues in innerHTML onclick)
          (function(leafIdx, fieldId) {
            hdr.querySelector('.apply-global-btn').addEventListener('click', function() {
              applyFieldToAll(leafIdx, fieldId);
            });
          })(idx, f.id);
          // init value from current global, fall back to field default
          var globalEl = document.getElementById(f.id + '_num') || document.getElementById(f.id);
          var initVal = globalEl ? parseFloat(globalEl.value) : f.def;
          if (isNaN(initVal)) initVal = f.def;
          // set number input (it's inside hdr, not yet in DOM — use querySelector)
          var numInput = hdr.querySelector('input[type=number]');
          numInput.value = initVal;
          // slider — init from current global value, fall back to field default
          var sl = document.createElement('input');
          sl.type = 'range'; sl.id = sid;
          sl.min = f.min; sl.max = f.max; sl.step = f.step;
          sl.value = Math.min(Math.max(initVal, f.min), f.max);
          sl.oninput = (function(s, n) { return function() { leafSliderChanged(s, n); }; })(sid, nid);
          wrap.appendChild(sl);
          // number → slider
          numInput.onchange = (function(s, n) {
            return function() { leafNumChanged(s, n); };
          })(sid, nid);
          panel.appendChild(wrap);
        });

        panels.appendChild(panel);
      })(i);
    }
  }

  function switchTab(idx) {
    currentTab = idx;
    document.querySelectorAll('.tab-btn').forEach(function(b, i) {
      b.classList.toggle('active', i === idx);
    });
    document.querySelectorAll('.leaf-panel').forEach(function(p, i) {
      p.classList.toggle('active', i === idx);
    });
    sketchup.highlightLeaf(idx);
  }

  function resetLeafPanel(idx) {
    LEAF_FIELDS.forEach(function(f) {
      if (f.sep) return;
      var sid = 'L' + idx + '_' + f.id;
      var nid = sid + '_num';
      var globalVal = parseFloat(document.getElementById(f.id).value || f.def);
      document.getElementById(sid).value = globalVal;
      document.getElementById(nid).value = globalVal;
    });
    update();
  }

  function applyFieldToAll(fromIdx, fieldId) {
    var count = parseInt(document.getElementById('count').value);
    var srcNum = document.getElementById('L' + fromIdx + '_' + fieldId + '_num');
    var val = srcNum ? parseFloat(srcNum.value) : parseFloat(document.getElementById('L' + fromIdx + '_' + fieldId).value);
    if (isNaN(val)) return;
    for (var i = 0; i < count; i++) {
      if (i === fromIdx) continue;
      var sl  = document.getElementById('L' + i + '_' + fieldId);
      var num = document.getElementById('L' + i + '_' + fieldId + '_num');
      if (sl)  sl.value  = Math.min(Math.max(val, parseFloat(sl.min)), parseFloat(sl.max));
      if (num) num.value = val;
    }
    update();
  }

  // Per-leaf: slider moved → sync number box
  function leafSliderChanged(sliderId, numId) {
    var val = document.getElementById(sliderId).value;
    document.getElementById(numId).value = val;
    update();
  }

  // Per-leaf: number typed → clamp to slider range then sync slider
  function leafNumChanged(sliderId, numId) {
    var numEl = document.getElementById(numId);
    var sl    = document.getElementById(sliderId);
    var v = parseFloat(numEl.value);
    if (isNaN(v)) return;
    sl.value = Math.min(Math.max(v, parseFloat(sl.min)), parseFloat(sl.max));
    update();
  }

  function toggleDoubleStem() {
    var on = document.getElementById('double_stem').checked;
    document.getElementById('stem_spacing_container').style.display = on ? 'block' : 'none';
    update();
  }

  function toggleCustomPerLeaf() {
    var on = document.getElementById('custom_per_leaf').checked;
    document.getElementById('leaf_tabs_container').classList.toggle('active', on);
    if (on) buildLeafPanels(parseInt(document.getElementById('count').value));
    update();
  }

  function onCountChange() {
    var count = parseInt(document.getElementById('count').value);
    document.getElementById('count_num').value = count;
    if (document.getElementById('custom_per_leaf').checked) buildLeafPanels(count);
    update();
  }

  function toggleFlat() {
    var isFlat = document.getElementById('is_flat').checked;
    document.getElementById('cupping_container').style.opacity = isFlat ? '0.4' : '1.0';
    document.getElementById('cupping').disabled          = isFlat;
    document.getElementById('cupping_num').disabled      = isFlat;
    update();
  }

  /* ── Slider ↔ Number sync helpers (global fields) ───────────────────── */
  // Slider moved → update number box, then rebuild
  function sliderChanged(sliderId, numId, _unit) {
    document.getElementById(numId).value = document.getElementById(sliderId).value;
    pushGlobalToLeafPanels(sliderId);
    update();
  }

  // Number typed → update slider (clamped to slider range), then rebuild
  function numChanged(sliderId, numId, _unit) {
    var numEl = document.getElementById(numId);
    var sl    = document.getElementById(sliderId);
    var v = parseFloat(numEl.value);
    if (isNaN(v)) return;
    // Clamp slider (slider has a fixed range; number box accepts anything)
    sl.value = Math.min(Math.max(v, parseFloat(sl.min)), parseFloat(sl.max));
    pushGlobalToLeafPanels(sliderId);
    update();
  }

  // When a global field changes, update all per-leaf panels that still match
  // the previous global value (i.e. haven't been individually customized).
  // This way global tweaks flow through unless a leaf was explicitly changed.
  function pushGlobalToLeafPanels(fieldId) {
    if (!document.getElementById('custom_per_leaf').checked) return;
    var count = parseInt(document.getElementById('count').value);
    var newValNum = document.getElementById(fieldId + '_num');
    var newVal = parseFloat(newValNum ? newValNum.value : document.getElementById(fieldId).value);
    if (isNaN(newVal)) return;
    for (var i = 0; i < count; i++) {
      var sl  = document.getElementById('L' + i + '_' + fieldId);
      var num = document.getElementById('L' + i + '_' + fieldId + '_num');
      if (!sl || !num) continue;
      sl.value  = Math.min(Math.max(newVal, parseFloat(sl.min)), parseFloat(sl.max));
      num.value = newVal;
    }
  }

  function getLeafOverrides(count) {
    if (!document.getElementById('custom_per_leaf').checked) return [];
    var result = [];
    for (var i = 0; i < count; i++) {
      var ov = {};
      LEAF_FIELDS.forEach(function(f) {
        if (f.sep) return;
        // prefer the number input so typed-beyond-slider values are captured
        var numEl = document.getElementById('L' + i + '_' + f.id + '_num');
        var slEl  = document.getElementById('L' + i + '_' + f.id);
        var el = numEl || slEl;
        if (el) ov[f.id] = parseFloat(el.value);
      });
      result.push(ov);
    }
    return result;
  }

  // Read a global field: prefer the number input (captures typed-beyond-slider values)
  function fieldVal(id) {
    var numEl = document.getElementById(id + '_num');
    return parseFloat(numEl ? numEl.value : document.getElementById(id).value);
  }

  function collectParams() {
    var count = parseInt(fieldVal('count'));
    return {
      count:           count,
      center_diameter: fieldVal('center_diameter'),
      spread_angle:    fieldVal('spread_angle'),
      base_z:          fieldVal('base_z'),
      tip_z:           fieldVal('tip_z'),
      length:          fieldVal('length'),
      max_width:       fieldVal('max_width'),
      curvature:       fieldVal('curvature'),
      cupping:         fieldVal('cupping'),
      border_size:     fieldVal('border_size'),
      segments:        parseInt(fieldVal('segments')),
      is_flat:         document.getElementById('is_flat').checked,
      avoid_collision: document.getElementById('avoid_collision').checked,
      double_stem:     document.getElementById('double_stem').checked,
      stem_spacing:    fieldVal('stem_spacing'),
      custom_per_leaf: document.getElementById('custom_per_leaf').checked,
      leaves:          getLeafOverrides(count)
    };
  }

  function update() {
    sketchup.updateLeaf(JSON.stringify(collectParams()));
  }

  function exportDrawing() {
    var p = collectParams();
    // attach current preset name if one is selected
    var sel = document.getElementById('preset_list');
    p._preset_name = (sel && sel.value) ? sel.value : (document.getElementById('preset_name').value.trim() || 'Unnamed');
    sketchup.exportDrawing(JSON.stringify(p));
  }

  window.onload = function() {
    toggleFlat();
    refreshPresetList('');
  };
</script>
</body>
</html>
    HTML

    @dialog.set_html(html)

    # ── Dialog callbacks ────────────────────────────────────────────────────────

    @dialog.add_action_callback("highlightLeaf") do |_ctx, raw|
      highlight_leaf(raw.to_i)
    end

    # Real-time update — erases and rebuilds @leaf_group in place
    @dialog.add_action_callback("updateLeaf") do |_ctx, raw|
      begin
        params = raw.is_a?(String) ? JSON.parse(raw) : raw
        build_leaf_cluster(params)
      rescue => e
        puts "LeafGenerator error: #{e.message}\n#{e.backtrace.first(3).join("\n")}"
      end
    end

    # ── Preset callbacks ────────────────────────────────────────────────────────

    @dialog.add_action_callback("listPresets") do |_ctx, selected_name|
      payload = JSON.generate({ names: list_presets, selected: (selected_name || '') })
      @dialog.execute_script("populatePresetList(#{payload})")
    end

    @dialog.add_action_callback("savePreset") do |_ctx, raw|
      begin
        obj  = JSON.parse(raw)
        name = obj['name']
        params = obj['params']
        if name && params
          save_preset(name, params)
          payload = JSON.generate({ names: list_presets, selected: name })
          @dialog.execute_script("populatePresetList(#{payload})")
          @dialog.execute_script("document.getElementById('preset_name').value = ''")
        end
      rescue => e
        puts "Preset save error: #{e.message}\n#{e.backtrace.first(2).join("\n")}"
      end
    end

    @dialog.add_action_callback("loadPreset") do |_ctx, name|
      data = load_preset(name)
      if data
        @dialog.execute_script("applyParams(#{JSON.generate(data)})")
      else
        puts "Preset '#{name}' not found."
      end
    end

    @dialog.add_action_callback("deletePreset") do |_ctx, name|
      delete_preset(name)
      payload = JSON.generate({ names: list_presets, selected: '' })
      @dialog.execute_script("populatePresetList(#{payload})")
    end

    @dialog.add_action_callback("renamePreset") do |_ctx, raw|
      begin
        obj      = JSON.parse(raw)
        old_name = obj['oldName']
        new_name = obj['newName']
        if old_name && new_name && rename_preset(old_name, new_name)
          payload = JSON.generate({ names: list_presets, selected: new_name })
          @dialog.execute_script("populatePresetList(#{payload})")
          @dialog.execute_script("document.getElementById('preset_name').value = ''")
        end
      rescue => e
        puts "Preset rename error: #{e.message}"
      end
    end

    @dialog.add_action_callback("exportDrawing") do |_ctx, raw|
      begin
        params   = JSON.parse(raw)
        out_path = export_drawing_sheet(params)
        safe_path = out_path.gsub('\\', '\\\\\\\\').gsub("'", "\\'")
        @dialog.execute_script("alert('Drawing sheet saved:\\n#{safe_path}')")
      rescue => e
        safe_msg = e.message.gsub('\\', '\\\\\\\\').gsub("'", "\\'")
        puts "Export error: #{e.message}\n#{e.backtrace.first(3).join("\n")}"
        @dialog.execute_script("alert('Export failed: #{safe_msg}')")
      end
    end

    @dialog.show
  end

end # module DynamicLeafGenerator

# ── Toolbar — registered once per SketchUp session ───────────────────────────
unless file_loaded?(__FILE__)
  toolbar = UI::Toolbar.new("Cityscape Leaves")

  cmd = UI::Command.new("Cityscape Leaves") { DynamicLeafGenerator.show_dialog }
  cmd.tooltip         = "Open Cityscape Leaves Generator"
  cmd.status_bar_text = "Open the Cityscape Leaves parametric generator"

  icon_dir  = File.dirname(__FILE__)
  small_ico = File.join(icon_dir, "leaf_icon_16.png")
  large_ico = File.join(icon_dir, "leaf_icon_24.png")
  cmd.small_icon = small_ico if File.exist?(small_ico)
  cmd.large_icon = large_ico if File.exist?(large_ico)

  toolbar.add_item(cmd)
  toolbar.restore

  file_loaded(__FILE__)
end


