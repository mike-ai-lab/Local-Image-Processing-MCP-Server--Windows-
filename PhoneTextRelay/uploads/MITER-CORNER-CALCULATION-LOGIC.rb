# SketchUp Ruby Script: Universal Cladding Generator (Running & Stack Bond)
# References: SketchUp Ruby API Documentation (Geom::Point3d, Entities#add_face)

require 'sketchup.rb'

module UniversalMiterCladding
  def self.generate
    model = Sketchup.active_model
    selection = model.selection

    faces = selection.grep(Sketchup::Face)
    if faces.empty?
      UI.messagebox("Please select connected vertical faces.")
      return
    end

    prompts = [
      "Pattern Type:",
      "Panel Width (mm):", 
      "Panel Height (mm):", 
      "Joint Width (mm):", 
      "Cavity Offset (mm):", 
      "Panel Thickness (mm):"
    ]
    dropdowns = ["Running Bond|Stack Bond", "", "", "", "", ""]
    defaults = ["Running Bond", 600.0, 300.0, 8.0, 50.0, 20.0]
    
    input = UI.inputbox(prompts, defaults, dropdowns, "Cladding Setup")
    return unless input

    pattern_type = input[0]
    p_width      = input[1].to_f.mm
    p_height     = input[2].to_f.mm
    j_width      = input[3].to_f.mm
    cavity       = input[4].to_f.mm
    thickness    = input[5].to_f.mm

    model.start_operation('Generate Cladding Panels', true)

    # 1. Map vertical corner edges shared between selected faces
    shared_corner_edges = []
    edges = faces.flat_map(&:edges).uniq

    edges.each do |e|
      if e.line[1].z.abs > 0.99
        adj_faces = e.faces.select { |f| faces.include?(f) }
        if adj_faces.length == 2
          shared_corner_edges << {
            edge: e,
            f1: adj_faces[0],
            f2: adj_faces[1]
          }
        end
      end
    end

    # Helper: Miter bisector vector calculation
    calc_corner_vectors = ->(pt, curr_face) do
      match = shared_corner_edges.find do |item|
        e = item[:edge]
        pt.distance_to_line(e.line) < 1.0.mm &&
          pt.z >= [e.start.position.z, e.end.position.z].min - 0.1.mm &&
          pt.z <= [e.start.position.z, e.end.position.z].max + 0.1.mm
      end

      if match
        f1 = match[:f1]
        f2 = match[:f2]
        n1 = f1.normal
        n2 = f2.normal

        unless n1.parallel?(n2)
          bisector = (n1 + n2).normalize
          dot = curr_face.normal.dot(bisector)
          scale = dot.abs > 0.001 ? (1.0 / dot) : 1.0

          v_in = bisector.clone
          v_in.length = cavity * scale
          v_out = bisector.clone
          v_out.length = (cavity + thickness) * scale
          return v_in, v_out
        end
      end

      n = curr_face.normal
      v_in = n.clone
      v_in.length = cavity
      v_out = n.clone
      v_out.length = cavity + thickness
      return v_in, v_out
    end

    # Analyze vertical bounds
    z_min = faces.map { |f| f.vertices.map { |v| v.position.z }.min }.min
    z_max = faces.map { |f| f.vertices.map { |v| v.position.z }.max }.max
    total_height = z_max - z_min

    num_courses = ((total_height + j_width) / (p_height + j_width)).ceil

    main_container = model.active_entities.add_group
    main_entities = main_container.entities

    add_quad_safely = ->(ents, p1, p2, p3, p4) do
      # Validate distinct points before creating faces
      return if p1 == p2 || p2 == p3 || p3 == p4 || p4 == p1
      begin
        ents.add_face([p1, p2, p3, p4])
      rescue
        ents.add_face([p1, p2, p3]) rescue nil
        ents.add_face([p1, p3, p4]) rescue nil
      end
    end

    create_panel_box = ->(pts_inner, pts_outer, parent_entities, orig_face) do
      grp = parent_entities.add_group
      ents = grp.entities

      begin
        f_out = ents.add_face(pts_outer)
        f_out.reverse! if f_out && f_out.normal.dot(orig_face.normal) < 0
      rescue
        add_quad_safely.call(ents, pts_outer[0], pts_outer[1], pts_outer[2], pts_outer[3])
      end

      begin
        f_in = ents.add_face(pts_inner)
        f_in.reverse! if f_in && f_in.normal.dot(orig_face.normal) > 0
      rescue
        add_quad_safely.call(ents, pts_inner[0], pts_inner[1], pts_inner[2], pts_inner[3])
      end

      4.times do |i|
        i_next = (i + 1) % 4
        p1 = pts_inner[i]
        p2 = pts_inner[i_next]
        p3 = pts_outer[i_next]
        p4 = pts_outer[i]
        add_quad_safely.call(ents, p1, p2, p3, p4)
      end
    end

    # Sort faces into a continuous sequence around corner edges
    ordered_faces = [faces.first]
    remaining = faces[1..-1]

    while !remaining.empty?
      curr = ordered_faces.last
      next_f = remaining.find { |rf| (curr.edges & rf.edges).any? { |e| e.line[1].z.abs > 0.99 } }
      if next_f
        ordered_faces << next_f
        remaining.delete(next_f)
      else
        ordered_faces << remaining.pop
      end
    end

    # Build coursing layout per face
    num_courses.times do |c|
      z_bottom = z_min + c * (p_height + j_width)
      z_top = [z_bottom + p_height, z_max].min
      next if z_bottom >= z_max

      is_staggered = (pattern_type == "Running Bond") && (c % 2 == 1)

      ordered_faces.each do |f|
        v_bottom_edge = nil
        f.outer_loop.edges.each do |e|
          if e.line[1].z.abs < 0.001
            v_bottom_edge = (e.end.position - e.start.position).normalize
            break
          end
        end
        v_bottom_edge ||= f.normal.cross(Geom::Vector3d.new(0, 0, 1)).cross(f.normal).normalize

        verts = f.outer_loop.vertices.map(&:position)
        min_p = verts.min_by { |p| Geom::Vector3d.new(p.x, p.y, 0).dot(v_bottom_edge) }
        max_p = verts.max_by { |p| Geom::Vector3d.new(p.x, p.y, 0).dot(v_bottom_edge) }

        u_dir = (max_p - min_p)
        face_w = u_dir.length
        u_dir.normalize!

        origin_pt = min_p

        # For staggered rows, lock starting joint to corner edge
        u_stagger = is_staggered ? [p_width / 2.0, face_w].min : 0.0

        u_curr = 0.0
        
        # Helper method to generate distinct 3D points
        make_pt = ->(base_pt, offset_dist, z_val) do
          p = base_pt.offset(u_dir, offset_dist)
          Geom::Point3d.new(p.x, p.y, z_val)
        end

        # If staggered, place initial corner-cut piece first
        if is_staggered && u_stagger > 1.mm
          pts_wall = [
            make_pt.call(origin_pt, 0.0, z_bottom),
            make_pt.call(origin_pt, u_stagger, z_bottom),
            make_pt.call(origin_pt, u_stagger, z_top),
            make_pt.call(origin_pt, 0.0, z_top)
          ]

          pts_inner = []
          pts_outer = []
          pts_wall.each do |pt|
            v_in, v_out = calc_corner_vectors.call(pt, f)
            pts_inner << pt.offset(v_in)
            pts_outer << pt.offset(v_out)
          end
          create_panel_box.call(pts_inner, pts_outer, main_entities, f)
          
          u_curr = u_stagger + j_width
        end

        # Continue placing remaining full and end pieces along face width
        while u_curr < face_w
          p_start = u_curr
          p_end = [u_curr + p_width, face_w].min

          if (p_end - p_start) > 1.mm
            pts_wall = [
              make_pt.call(origin_pt, p_start, z_bottom),
              make_pt.call(origin_pt, p_end, z_bottom),
              make_pt.call(origin_pt, p_end, z_top),
              make_pt.call(origin_pt, p_start, z_top)
            ]

            pts_inner = []
            pts_outer = []

            pts_wall.each do |pt|
              v_in, v_out = calc_corner_vectors.call(pt, f)
              pts_inner << pt.offset(v_in)
              pts_outer << pt.offset(v_out)
            end

            create_panel_box.call(pts_inner, pts_outer, main_entities, f)
          end

          u_curr += p_width + j_width
        end
      end
    end

    model.commit_operation
  end
end

UniversalMiterCladding.generate