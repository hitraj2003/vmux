# Marks prompts, commands and exit codes for Vmux (OSC 133, OSC 9;9). Runs after the user's profile.
if (-not (Test-Path variable:global:__vmux)) {
  $global:__vmux = @{ prompt = $function:prompt; read = $null; ran = $false; seen = -1 }
  function global:prompt {
    $ok = $global:?
    $code = $global:LASTEXITCODE
    $e = [string][char]27; $b = [string][char]7
    $last = Get-History -Count 1
    $id = if ($last) { $last.Id } else { -1 }
    $marks = ''
    if ($global:__vmux.ran -or ($null -eq $global:__vmux.read -and $id -ne $global:__vmux.seen)) {
      $result = if ($ok) { 0 } elseif ($code) { $code } else { 1 }
      $marks += $e + ']133;D;' + $result + $b
    }
    $global:__vmux.ran = $false; $global:__vmux.seen = $id
    if ($pwd.Provider.Name -eq 'FileSystem') { $marks += $e + ']9;9;' + $pwd.ProviderPath + $b }
    $marks += $e + ']133;A' + $b
    # The user's own prompt sees the same result as without Vmux.
    if (-not $ok) { Write-Error 'failed' -ErrorAction Ignore }
    $text = & $global:__vmux.prompt
    $global:LASTEXITCODE = $code
    $marks + $text + $e + ']133;B' + $b
  }
  if (Test-Path function:PSConsoleHostReadLine) {
    $global:__vmux.read = $function:PSConsoleHostReadLine
    function global:PSConsoleHostReadLine {
      $line = & $global:__vmux.read
      if ($line -and $line.Trim()) {
        $global:__vmux.ran = $true
        $text = try { [uri]::EscapeDataString($line) } catch { '' }
        [Console]::Write([string][char]27 + ']133;C;cmdline_url=' + $text + [char]7)
      }
      $line
    }
  }
}
