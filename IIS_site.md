icacls "D:\aitracking" /grant "IIS_IUSRS:(OI)(CI)RX" /T

Import-Module WebAdministration
New-Website -Name "aitracking.scorpiongroup.in" `
            -PhysicalPath "D:\aitracking" `
            -HostHeader "aitracking.scorpiongroup.in" `
            -Port 443 `
            -Ssl

$cert = Get-ChildItem Cert:\LocalMachine\My | Where-Object Thumbprint -EQ "3EBAF33D39A15CCCADC31B7E76763121857119E6"
New-WebBinding -Name "aitracking.scorpiongroup.in" -Protocol https -Port 443 -HostHeader "aitracking.scorpiongroup.in" -SslFlags 1
(Get-WebBinding -Name "aitracking.scorpiongroup.in" -Protocol https).AddSslCertificate($cert.Thumbprint, "my")


