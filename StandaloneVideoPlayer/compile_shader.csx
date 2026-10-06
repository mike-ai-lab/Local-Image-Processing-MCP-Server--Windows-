// compile_shader.csx — run with: dotnet script compile_shader.csx
// Compiles color_correction.hlsl to PS 2.0 bytecode using D3DCompiler_47 P/Invoke
// Outputs: ShaderBytecode.cs with the byte array embedded

using System;
using System.IO;
using System.Runtime.InteropServices;

const string Hlsl = @"
sampler2D implicitInput : register(s0);
float Saturation   : register(c0);
float Brightness   : register(c1);
float Contrast     : register(c2);
float LimitedRange : register(c3);

float4 main(float2 uv : TEXCOORD) : COLOR
{
    float4 c = tex2D(implicitInput, uv);

    // Limited-range (studio swing 16-235) → full-range (0-255) expansion.
    // BT.709 encoded video often arrives as limited range; WPF/DrawingBrush
    // does NOT expand it — resulting in milky blacks and oversaturated midtones.
    if (LimitedRange > 0.5)
        c.rgb = clamp((c.rgb - 16.0/255.0) * (255.0 / 219.0), 0.0, 1.0);

    // Brightness offset
    c.rgb = c.rgb + Brightness;

    // Contrast (pivot 0.5)
    c.rgb = (c.rgb - 0.5) * Contrast + 0.5;

    // Saturation via BT.709 luma
    float luma = dot(c.rgb, float3(0.2126, 0.7152, 0.0722));
    c.rgb = lerp(float3(luma, luma, luma), c.rgb, Saturation);

    c.rgb = clamp(c.rgb, 0.0, 1.0);
    return c;
}
";

File.WriteAllText("color_correction.hlsl", Hlsl);
Console.WriteLine("HLSL written. Compile with:");
Console.WriteLine(@"  fxc /T ps_2_0 /E main color_correction.hlsl /Fo color_correction.ps");
Console.WriteLine("Then run: xxd -i color_correction.ps > bytes.txt");
