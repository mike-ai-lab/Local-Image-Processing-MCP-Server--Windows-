# Install Gemini AI dependencies for LaptopMCP

Write-Host "Installing Gemini AI dependencies..." -ForegroundColor Cyan

# Activate virtual environment
$venvPath = Join-Path $PSScriptRoot ".venv\Scripts\Activate.ps1"

if (Test-Path $venvPath) {
    Write-Host "Activating virtual environment..." -ForegroundColor Yellow
    & $venvPath
} else {
    Write-Host "Virtual environment not found. Creating one..." -ForegroundColor Yellow
    python -m venv .venv
    & $venvPath
}

# Install google-generativeai package
Write-Host "`nInstalling google-generativeai package..." -ForegroundColor Yellow
pip install google-generativeai>=0.8.0

# Check if pytesseract is installed (for OCR tools)
Write-Host "`nInstalling pytesseract package..." -ForegroundColor Yellow
pip install pytesseract>=0.3.10

Write-Host "`n✓ Installation complete!" -ForegroundColor Green
Write-Host "`nNext steps:" -ForegroundColor Cyan
Write-Host "1. Get your Gemini API key from: https://aistudio.google.com/apikey" -ForegroundColor White
Write-Host "2. Add it to config.json: `"gemini_api_key`": `"YOUR_KEY_HERE`"" -ForegroundColor White
Write-Host "3. Restart the LaptopMCP server" -ForegroundColor White
Write-Host "`nFor more information, see GEMINI_SETUP.md" -ForegroundColor Cyan

Read-Host "`nPress Enter to exit"
