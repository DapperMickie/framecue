param([Parameter(Mandatory = $true)][string]$Directory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voice = $synth.GetInstalledVoices() |
        Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'en' } |
        Sort-Object { $_.VoiceInfo.Name -notlike '*Zira*' } |
        Select-Object -First 1
    if (!$voice) { throw 'Install an offline English Windows speech voice first.' }
    $synth.SelectVoice($voice.VoiceInfo.Name)
    $synth.Rate = 1
    $lines = @(
        'I have two lamps in my shopping bag.'
        'Watch me click the plus button once.'
        'What happened to the quantity, and the total?'
        'Explain the bug and suggest a fix.'
    )
    for ($i = 0; $i -lt $lines.Length; $i++) {
        $synth.SetOutputToWaveFile((Join-Path $Directory "line-$i.wav"))
        $synth.Speak($lines[$i])
        $synth.SetOutputToNull()
    }
    Write-Output $synth.Voice.Name
} finally {
    $synth.Dispose()
}
