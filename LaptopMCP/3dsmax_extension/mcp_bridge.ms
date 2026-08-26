-- 3ds Max MCP Bridge v4.0
-- TCP server inside 3ds Max, newline-delimited JSON-RPC protocol.
--
-- LOAD: fileIn @"C:\Users\Administrator\Local Image Processing MCP Server (Windows)\LaptopMCP\3dsmax_extension\mcp_bridge.ms"
-- STOP: MCPBridge.stop()

global MCPBridge, _mcpServer, _mcpRunning, _mcpTimer

-- Kill previous instance
try (
    if _mcpTimer != undefined do (
        try(dotNet.removeAllEventHandlers _mcpTimer)catch()
        try(_mcpTimer.Stop())catch()
        _mcpTimer = undefined
    )
    if _mcpServer != undefined do (
        try(_mcpServer.Stop())catch()
        _mcpServer = undefined
    )
    _mcpRunning = false
) catch()
sleep 0.3

_mcpServer  = undefined
_mcpRunning = false
_mcpTimer   = undefined

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
fn _s v = ( if v == undefined then "" else (v as string) )

fn mcpStr v = (
    local s = _s v
    s = substituteString s "\\" "\\\\"
    s = substituteString s "\"" "\\\""
    s = substituteString s "\n" "\\n"
    s = substituteString s "\r" ""
    s = substituteString s "\t" "\\t"
    "\"" + s + "\""
)

fn mcpVal v = (
    if v == undefined then return "null"
    local cls = classof v
    if cls == Integer      then return (_s v)
    if cls == Float        then return (_s v)
    if cls == BooleanClass then return (if v then "true" else "false")
    if cls == String then (
        if v.count == 0 then return "\"\""
        if v == "true" or v == "false" or v == "null" then return v
        local fc = v[1]
        if fc == "{" or fc == "[" then return v
        return (mcpStr v)
    )
    return (mcpStr (_s v))
)

fn mcpOk idStr r = (
    local rv = try(mcpVal r)catch("null")
    if rv == undefined then rv = "null"
    "{\"jsonrpc\":\"2.0\",\"id\":" + (_s idStr) + ",\"result\":" + rv + "}"
)

fn mcpErr idStr msg = (
    local m = try(mcpStr (_s msg))catch("\"error\"")
    if m == undefined then m = "\"error\""
    "{\"jsonrpc\":\"2.0\",\"id\":" + (_s idStr) + ",\"error\":{\"code\":-32603,\"message\":" + m + "}}"
)

-- Extract id field
fn mcpGetId json = (
    local pos = findString json "\"id\":"
    if pos == 0 then return "1"
    local start = pos + 5
    local result = ""
    local idx = start
    while idx <= json.count do (
        local ch = json[idx]
        if ch == "," or ch == "}" then exit
        result += ch
        idx += 1
    )
    result = trimLeft (trimRight result)
    if result == "" then "1" else result
)

-- Extract a JSON string field while tolerating whitespace around ':'
-- This is intentionally lightweight (no JSON dependency) but handles the
-- normal MCP JSON-RPC formatting emitted by the Python MCP client.
fn mcpGetStringField json field = (
    local key = "\"" + field + "\""
    local pos = findString json key
    if pos == 0 then return ""
    local idx = pos + key.count
    while idx <= json.count and (json[idx] == " " or json[idx] == "\t" or json[idx] == "\r" or json[idx] == "\n") do idx += 1
    if idx > json.count or json[idx] != ":" then return ""
    idx += 1
    while idx <= json.count and (json[idx] == " " or json[idx] == "\t" or json[idx] == "\r" or json[idx] == "\n") do idx += 1
    if idx > json.count or json[idx] != "\"" then return ""
    idx += 1
    local result = ""
    while idx <= json.count do (
        local ch = json[idx]
        if ch == "\"" then (
            local bs = 0
            local j = idx - 1
            while j >= 1 and json[j] == "\\" do (bs += 1; j -= 1)
            if (mod bs 2) == 0 then exit
        )
        result += ch
        idx += 1
    )
    result
)

-- Extract method. Supports both compact and pretty-printed JSON.
fn mcpGetMethod json = (
    local result = mcpGetStringField json "method"
    if result == "" then return ""
    result
)

-- Extract name from inside params (for tools/call), tolerating whitespace.
fn mcpGetName json = (
    local pp = findString json "\"params\""
    if pp == 0 then return ""
    local region = substring json pp (json.count - pp + 1)
    local result = mcpGetStringField region "name"
    result
)

-- Extract code value with whitespace and escaped-quote awareness.
-- MCP sends code inside params.arguments, but searching the whole request
-- keeps this compatible with direct eval_ms/run_maxscript requests too.
fn mcpGetCode json = (
    local result = mcpGetStringField json "code"
    result = substituteString result "\\n"  "\n"
    result = substituteString result "\\t"  "\t"
    result = substituteString result "\\\"" "\""
    result = substituteString result "\\\\" "\\"
    result
)

-- ---------------------------------------------------------------------------
-- Named handlers
-- ---------------------------------------------------------------------------
fn mcpSceneInfo = (
    local objArr = ""
    local n = 0
    for o in objects do (
        if n > 0 then objArr += ","
        objArr += "{\"name\":" + (mcpStr o.name) + \
                  ",\"type\":" + (mcpStr (_s (classof o))) + \
                  ",\"pos\":[" + (_s o.pos.x) + "," + (_s o.pos.y) + "," + (_s o.pos.z) + "]}"
        n += 1
    )
    local matArr = ""
    local matNames = #()
    for o in objects do (
        if o.material != undefined then appendIfUnique matNames (_s o.material.name)
    )
    local mi = 1
    while mi <= matNames.count do (
        if mi > 1 then matArr += ","
        matArr += mcpStr matNames[mi]
        mi += 1
    )
    local camArr = ""
    local cn = 0
    for o in cameras do (
        if cn > 0 then camArr += ","
        camArr += "{\"name\":" + (mcpStr o.name) + \
                  ",\"pos\":[" + (_s o.pos.x) + "," + (_s o.pos.y) + "," + (_s o.pos.z) + "]}"
        cn += 1
    )
    local fp = ""
    try ( fp = maxFilePath + maxFileName ) catch ()
    if fp == undefined then fp = ""
    "{\"object_count\":" + (_s objects.count) + \
    ",\"objects\":[" + objArr + "]" + \
    ",\"material_count\":" + (_s matNames.count) + \
    ",\"materials\":[" + matArr + "]" + \
    ",\"cameras\":[" + camArr + "]" + \
    ",\"current_file\":" + (mcpStr fp) + "}"
)

fn mcpSelection = (
    local arr = ""
    local n = 0
    for o in selection do (
        if n > 0 then arr += ","
        arr += "{\"name\":" + (mcpStr o.name) + \
               ",\"type\":" + (mcpStr (_s (classof o))) + \
               ",\"pos\":[" + (_s o.pos.x) + "," + (_s o.pos.y) + "," + (_s o.pos.z) + "]}"
        n += 1
    )
    "{\"selection\":[" + arr + "],\"count\":" + (_s selection.count) + "}"
)

fn mcpMaterials = (
    local entries = #()
    for o in objects do (
        if o.material != undefined then (
            local e = "{\"name\":" + (mcpStr o.material.name) + \
                      ",\"class\":" + (mcpStr (_s (classof o.material))) + "}"
            appendIfUnique entries e
        )
    )
    local arr = ""
    local ei = 1
    while ei <= entries.count do (
        if ei > 1 then arr += ","
        arr += entries[ei]
        ei += 1
    )
    "{\"materials\":[" + arr + "],\"count\":" + (_s entries.count) + "}"
)

fn mcpEval code = (
    local result = undefined
    try (
        result = execute code
    ) catch (
        local err = ""
        try ( err = _s (getCurrentException()) ) catch ( err = "MAXScript error" )
        return ("{\"ms_error\":true,\"message\":" + (mcpStr err) + "}")
    )
    mcpVal result
)

-- ---------------------------------------------------------------------------
-- Dispatch
-- ---------------------------------------------------------------------------
fn mcpDispatch method code = (
    local r = undefined
    try (
        r = case method of (
            "__shutdown__":  ( _mcpRunning = false; "\"stopping\"" )
            "ping":          "\"pong\""
            "eval_ms":       (mcpEval code)
            "run_maxscript": (mcpEval code)
            "get_scene_info":(mcpSceneInfo())
            "get_objects":   (mcpSceneInfo())
            "get_selection": (mcpSelection())
            "get_materials": (mcpMaterials())
            default: ("{\"ms_error\":true,\"message\":\"Unknown method: " + (_s method) + "\"}")
        )
    ) catch (
        local err = ""
        try ( err = _s (getCurrentException()) ) catch ( err = "dispatch error" )
        r = "{\"ms_error\":true,\"message\":" + (mcpStr err) + "}"
    )
    if r == undefined then "null" else r
)

-- ---------------------------------------------------------------------------
-- Process one request line
-- ---------------------------------------------------------------------------
fn mcpProcess line = (
    local idStr = "1"
    try ( idStr = mcpGetId line ) catch ()
    if idStr == undefined or idStr == "" then idStr = "1"
    try (
        local method = ""
        try ( method = mcpGetMethod line ) catch ()
        if method == undefined then method = ""
        if method == "tools/call" then (
            local n = ""
            try ( n = mcpGetName line ) catch ()
            if n != undefined and n != "" then method = n
        )
        local code = ""
        try ( code = mcpGetCode line ) catch ()
        if code == undefined then code = ""
        local result = mcpDispatch method code
        mcpOk idStr result
    ) catch (
        local err = ""
        try ( err = _s (getCurrentException()) ) catch ( err = "internal error" )
        mcpErr idStr err
    )
)

-- ---------------------------------------------------------------------------
-- Poll callback (module-level fn — timer can reference it)
-- ---------------------------------------------------------------------------
fn mcpPoll sender args = (
    if not _mcpRunning or _mcpServer == undefined then return()
    try (
        while _mcpServer.Pending() do (
            local client = _mcpServer.AcceptTcpClient()
            client.ReceiveTimeout = 10000
            client.SendTimeout    = 10000
            try (
                local stream = client.GetStream()
                stream.ReadTimeout  = 10000
                stream.WriteTimeout = 10000
                local reader = dotNetObject "System.IO.StreamReader" stream
                local writer = dotNetObject "System.IO.StreamWriter" stream
                writer.AutoFlush = true
                local line = reader.ReadLine()
                if line != undefined and line != "" then (
                    local resp = mcpProcess line
                    writer.WriteLine resp
                    writer.Flush()
                )
            ) catch (
                format "[MCP Bridge] Client error: %\n" (getCurrentException())
            )
            try ( client.Close() ) catch ()
        )
    ) catch (
        format "[MCP Bridge] Poll error: %\n" (getCurrentException())
    )
)

-- ---------------------------------------------------------------------------
-- Public API
-- ---------------------------------------------------------------------------
struct MCPBridgeAPI (
    fn start = (
        if _mcpRunning == true then (
            format "[MCP Bridge] Already running on 127.0.0.1:9877\n"
            return true
        )
        try (
            local ip = (dotNetClass "System.Net.IPAddress").Parse("127.0.0.1")
            _mcpServer = dotNetObject "System.Net.Sockets.TcpListener" ip 9877
            _mcpServer.Start()
            _mcpRunning = true
            _mcpTimer = dotNetObject "System.Windows.Forms.Timer"
            _mcpTimer.Interval = 50
            dotNet.addEventHandler _mcpTimer "Tick" mcpPoll
            _mcpTimer.Start()
            format "[MCP Bridge] Server started on 127.0.0.1:9877 (v4.0)\n"
            true
        ) catch (
            format "[MCP Bridge] Failed to start: %\n" (getCurrentException())
            false
        )
    ),
    fn stop = (
        _mcpRunning = false
        if _mcpTimer != undefined do (
            try(dotNet.removeAllEventHandlers _mcpTimer)catch()
            try(_mcpTimer.Stop())catch()
            _mcpTimer = undefined
        )
        if _mcpServer != undefined do (
            try(_mcpServer.Stop())catch()
            _mcpServer = undefined
        )
        format "[MCP Bridge] Stopped\n"
    ),
    fn status = (
        format "[MCP Bridge] %\n" (if _mcpRunning == true then "Running on 127.0.0.1:9877 (v4.0)" else "Stopped")
        _mcpRunning == true
    )
)

MCPBridge = MCPBridgeAPI()
MCPBridge.start()
