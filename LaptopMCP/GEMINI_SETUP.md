# Gemini AI Image Tools Setup

The LaptopMCP server now includes Gemini AI-powered image generation and editing tools.

## Prerequisites

1. **Google API Key**: You need a Gemini API key from Google AI Studio
   - Visit: https://aistudio.google.com/apikey
   - Create a new API key
   - Copy the key for configuration

2. **Python Package**: The `google-generativeai` package (already in requirements.txt)

## Configuration

### Option 1: Config File (Recommended)

Edit `LaptopMCP/config.json` and add your API key:

```json
{
    "gemini_api_key": "YOUR_API_KEY_HERE",
    ...
}
```

### Option 2: Environment Variable

Set the environment variable before starting the server:

```powershell
$env:GEMINI_API_KEY = "YOUR_API_KEY_HERE"
```

Or add it to your system environment variables for persistence.

## Installation

Install the required package:

```powershell
cd LaptopMCP
.\.venv\Scripts\Activate.ps1
pip install google-generativeai
```

## Available Tools

### 1. gemini_generate_images

Generate new images from text descriptions.

**Parameters:**
- `prompt` (required): Detailed description of what you want to generate
- `output_folder` (required): Where to save the generated images
- `count`: Number of images to generate (1-8, default: 1)
- `filename_prefix`: Prefix for output files (default: "gemini_gen")
- `aspect_ratio`: Image dimensions ('1:1', '16:9', '9:16', '4:3', '3:4')
- `negative_prompt`: What to avoid in the images
- `safety_filter`: Safety level ('block_none', 'block_some', 'block_most')

**Example:**
```python
result = gemini_generate_images(
    prompt="A serene mountain landscape at sunset with a lake reflection",
    output_folder="C:/Users/Administrator/Desktop/generated",
    count=3,
    aspect_ratio="16:9"
)
```

### 2. gemini_edit_image

Edit an existing image using AI.

**Parameters:**
- `input_file` (required): Path to the image to edit
- `prompt` (required): Description of the edits to make
- `output_file` (required): Where to save the edited image
- `reference_images`: Optional additional reference images for context
- `model`: Gemini vision model (default: "gemini-2.0-flash-exp")

**How it works:**
1. Gemini analyzes the input image using vision AI
2. Creates an enhanced prompt combining the image analysis with your edit instructions
3. Generates the edited image using Imagen while maintaining the original style

**Example:**
```python
result = gemini_edit_image(
    input_file="C:/Photos/landscape.jpg",
    prompt="Change the sky to dramatic sunset colors with orange and purple",
    output_file="C:/Photos/landscape_edited.png"
)
```

### 3. gemini_batch_edit_images

Edit multiple images in a folder with the same instruction.

**Parameters:**
- `input_folder` (required): Folder containing images to edit
- `prompt` (required): Edit instruction to apply to all images
- `output_folder` (required): Where to save edited images
- `recursive`: Process subfolders (default: false)
- `model`: Gemini vision model (default: "gemini-2.0-flash-exp")

**Example:**
```python
result = gemini_batch_edit_images(
    input_folder="C:/Photos/vacation",
    prompt="Enhance colors and add slight vignette effect",
    output_folder="C:/Photos/vacation_enhanced",
    recursive=True
)
```

## Tips for Best Results

### Image Generation
- Be specific and detailed in your prompts
- Include style, mood, lighting, and composition details
- Use negative prompts to avoid unwanted elements
- Experiment with different aspect ratios for your use case

### Image Editing
- Be clear about what you want to change
- The AI maintains the original composition and style
- Reference images can help convey the desired style
- Complex edits may require multiple steps

## Troubleshooting

**Error: "GEMINI_API_KEY environment variable not set"**
- Make sure you've added your API key to config.json or set the environment variable

**Error: "API key is invalid"**
- Verify your API key is correct
- Check that your API key has access to Gemini models

**Generation fails with safety filter**
- Try adjusting the `safety_filter` parameter
- Rephrase your prompt to be less ambiguous

**Poor edit results**
- Make your edit instructions more specific
- Try breaking complex edits into smaller steps
- Add reference images for style guidance

## Model Information

- **Generation Model**: imagen-3.0-generate-001 (Google's latest Imagen model)
- **Vision Model**: gemini-2.0-flash-exp (Gemini's vision capabilities)

## API Costs

Check Google AI Studio for current pricing:
- https://ai.google.dev/pricing

Image generation typically uses tokens based on the prompt and image dimensions.
