param(
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$ElectronPid,
    [Parameter(Mandatory)][ValidateRange(1,9007199254740991)][long]$Version,
    [Parameter(Mandatory)][ValidateSet('confirm','cancel')][string]$Action
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
    throw 'E2E_NO_INTERACTIVE_DESKTOP: native restore needs an interactive Windows desktop'
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class RestoreWindow {
    public delegate bool EnumProc(IntPtr hwnd, IntPtr arg);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc f, IntPtr arg);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr w, EnumProc f, IntPtr arg);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr h, StringBuilder b, int n);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder b, int n);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
    public static uint Owner(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }
    public static string Text(IntPtr h) { var b=new StringBuilder(4096); GetWindowText(h,b,b.Capacity); return b.ToString(); }
    public static string Class(IntPtr h) { var b=new StringBuilder(256); GetClassName(h,b,b.Capacity); return b.ToString(); }
    public static IntPtr[] Windows(uint owner) { var r=new List<IntPtr>(); EnumWindows((h,l)=>{ if(Owner(h)==owner && IsWindowVisible(h)) r.Add(h); return true; },IntPtr.Zero); return r.ToArray(); }
    public static IntPtr[] Children(IntPtr parent, uint owner) { var r=new List<IntPtr>(); EnumChildWindows(parent,(h,l)=>{ if(Owner(h)==owner && IsWindowVisible(h)) r.Add(h); return true; },IntPtr.Zero); return r.ToArray(); }
    public static bool Matches(IntPtr dialog, IntPtr button, uint owner, string title, string caption, int id) {
        return IsWindow(dialog) && IsWindow(button) && Owner(dialog)==owner && Owner(button)==owner &&
            Class(dialog)=="#32770" && Text(dialog)==title && IsWindowVisible(dialog) &&
            IsChild(dialog,button) && GetAncestor(button,2)==dialog && Class(button)=="Button" &&
            Text(button).Replace("&", "")==caption && IsWindowVisible(button) && IsWindowEnabled(button) &&
            GetDlgCtrlID(button)==id;
    }
    public static int Send(IntPtr dialog, IntPtr button, uint owner, string title, string caption, int id, string method, uint timeout) {
        if (!Matches(dialog,button,owner,title,caption,id)) return -1;
        IntPtr result;
        if (method=="BM_CLICK") return SendMessageTimeout(button,0xF5,IntPtr.Zero,IntPtr.Zero,2,timeout,out result)!=IntPtr.Zero ? 1 : 0;
        // WM_COMMAND: low word is the actual control ID, high word is BN_CLICKED (0),
        // and lParam identifies the verified button. No focus changes or global input.
        if (method=="WM_COMMAND" && id>0 && id<=65535) return SendMessageTimeout(dialog,0x111,new IntPtr(id),button,2,timeout,out result)!=IntPtr.Zero ? 1 : 0;
        if (method=="WM_CLOSE") return SendMessageTimeout(dialog,0x10,IntPtr.Zero,IntPtr.Zero,2,timeout,out result)!=IntPtr.Zero ? 1 : 0;
        return -1;
    }
}
'@
# Windows PowerShell 5.1 interprets a BOM-less file as ANSI; use code points for labels.
$title = -join (0x6062,0x590d,0x7ae0,0x8282,0x6b63,0x6587 | ForEach-Object { [char]$_ })
$ok = -join (0x786e,0x5b9a | ForEach-Object { [char]$_ })
$cancel = -join (0x53d6,0x6d88 | ForEach-Object { [char]$_ })
$wanted = if ($Action -eq 'confirm') { $ok } else { $cancel }
$versionPattern = 'v' + $Version + '(?![0-9])'
$deadline = [DateTime]::UtcNow.AddSeconds(15)
$seen = @{}
$initialProcess = Get-Process -Id $ElectronPid -ErrorAction Stop
$startTime = $initialProcess.StartTime
function Assert-OwnerAlive {
    $current = Get-Process -Id $ElectronPid -ErrorAction SilentlyContinue
    if (-not $current -or $current.StartTime -ne $startTime) { throw 'E2E Electron exited before native restore completed' }
}
function Wait-DialogClosed($dialog, [int]$graceMs) {
    $until = [DateTime]::UtcNow.AddMilliseconds($graceMs)
    if ($until -gt $deadline) { $until = $deadline }
    do {
        if (-not [RestoreWindow]::IsWindow($dialog)) {
            Assert-OwnerAlive
            return $true
        }
        if ([DateTime]::UtcNow -ge $until) { return $false }
        Start-Sleep -Milliseconds 40
    } while ($true)
}
function Complete-Restore([string]$method) {
    Write-Output "WIN32_RESTORE_INVOKED pid=$ElectronPid version=$Version action=$Action method=$method closed=true"
    exit 0
}
do {
    Assert-OwnerAlive
    $matching = @()
    foreach ($window in [RestoreWindow]::Windows($ElectronPid)) {
        $class = [RestoreWindow]::Class($window)
        $name = [RestoreWindow]::Text($window)
        $seen["$window"] = "[$class] $name"
        if ($class -cne '#32770' -or $name -cne $title) { continue }
        $children = @([RestoreWindow]::Children($window,$ElectronPid) | ForEach-Object {
            [pscustomobject]@{ Handle=$_; Class=[RestoreWindow]::Class($_); Text=[RestoreWindow]::Text($_).Replace('&','') }
        })
        $seen["$window"] += ' children: ' + (($children | ForEach-Object { '[' + $_.Class + '] ' + $_.Text }) -join ', ')
        $versionFound = @($children | Where-Object { $_.Class -ne 'Button' -and $_.Text -cmatch $versionPattern }).Count -gt 0
        if (-not $versionFound) {
            try {
                # Modern Win32 task dialogs put text in DirectUI and expose it only via UIA.
                $root = [Windows.Automation.AutomationElement]::FromHandle($window)
                $desc = $root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
                $names = @($desc | ForEach-Object { $_.Current.Name } | Where-Object { $_ })
                $seen["$window"] += ' UIA: ' + ($names -join ' | ')
                $versionFound = @($names | Where-Object { $_ -cmatch $versionPattern }).Count -gt 0
            } catch { $seen["$window"] += ' UIA read failed: ' + $_.Exception.Message }
        }
        if (-not $versionFound) { continue }
        $buttons = @($children | Where-Object { $_.Class -eq 'Button' })
        $choice = @($buttons | Where-Object { $_.Text -ceq $wanted })
        if ((@($buttons | Where-Object Text -CEQ $ok)).Count -eq 1 -and
            (@($buttons | Where-Object Text -CEQ $cancel)).Count -eq 1 -and $choice.Count -eq 1) {
            $button = $choice[0].Handle
            $controlId = [RestoreWindow]::GetDlgCtrlID($button)
            if ([RestoreWindow]::Matches($window,$button,$ElectronPid,$title,$wanted,$controlId)) {
                $matching += [pscustomobject]@{ Window=$window; Button=$button; ControlId=$controlId }
            }
        }
    }
    if ($matching.Count -gt 1) { throw 'E2E Native restore dialog is not unique' }
    if ($matching.Count -eq 1) {
        $candidate = $matching[0]
        $dialog = $candidate.Window
        $button = $candidate.Button
        $controlId = $candidate.ControlId
        $attempted = $null
        try {
            # Scope UIA to the unique verified HWND, never the global accessibility tree.
            $element = [Windows.Automation.AutomationElement]::FromHandle($button)
            $pattern = $null
            if ($element.Current.ProcessId -eq $ElectronPid -and $element.Current.IsEnabled -and
                $element.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern) -and
                [DateTime]::UtcNow -lt $deadline -and
                [RestoreWindow]::Matches($dialog,$button,$ElectronPid,$title,$wanted,$controlId)) {
                $attempted = 'UIA'
                $pattern.Invoke()
            }
        } catch { Write-Output ('UIA invoke unavailable: ' + $_.Exception.Message) }
        if ($attempted -and (Wait-DialogClosed $dialog 750)) { Complete-Restore $attempted }

        # Modern task dialog buttons can have ID 0. UIA and BM_CLICK target the HWND;
        # WM_COMMAND needs a usable control ID. WM_CLOSE is a cancel-only last resort.
        $methods = @('BM_CLICK')
        if ($controlId -gt 0 -and $controlId -le 65535) { $methods += 'WM_COMMAND' }
        if ($Action -eq 'cancel') { $methods += 'WM_CLOSE' }
        foreach ($method in $methods) {
            if (-not [RestoreWindow]::IsWindow($dialog)) {
                if ($attempted -and (Wait-DialogClosed $dialog 0)) { Complete-Restore $attempted }
                throw 'E2E Native restore dialog disappeared before any action was sent'
            }
            Assert-OwnerAlive
            $remaining = [int][Math]::Floor(($deadline - [DateTime]::UtcNow).TotalMilliseconds)
            if ($remaining -le 0) { break }
            if (-not [RestoreWindow]::Matches($dialog,$button,$ElectronPid,$title,$wanted,$controlId)) {
                if ($attempted -and (Wait-DialogClosed $dialog 0)) { Complete-Restore $attempted }
                throw 'E2E Native restore dialog or action button changed before fallback'
            }
            $delivery = [RestoreWindow]::Send($dialog,$button,$ElectronPid,$title,$wanted,$controlId,$method,[Math]::Min(1200,$remaining))
            if ($delivery -lt 0) {
                if ($attempted -and (Wait-DialogClosed $dialog 0)) { Complete-Restore $attempted }
                throw 'E2E Native restore dialog or action button changed during fallback'
            }
            $attempted = $method
            Write-Output "Native restore attempt method=$method delivered=$($delivery -eq 1) hwnd=$dialog controlId=$controlId"
            if (Wait-DialogClosed $dialog 750) { Complete-Restore $method }
        }
        if ($attempted -and (Wait-DialogClosed $dialog 0)) { Complete-Restore $attempted }
        throw "E2E Native restore dialog did not close for pid=$ElectronPid hwnd=$dialog version=$Version action=$Action"
    }
    Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $deadline)
$seen.Values | Write-Output
throw "E2E Native restore dialog not found for pid=$ElectronPid and version=$Version"
