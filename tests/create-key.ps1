# Create a NEW disposable test key with an owner-only ACL. Never change an existing key.
param([string]$Folder,[ValidateSet('key','encrypted')][string]$Name)
$ErrorActionPreference='Stop'
$target=[IO.FileInfo]::new((Join-Path $Folder $Name))
$parent=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'tmp')).Path
if ($target.Directory.Parent.FullName -ne $parent -or $target.Exists) {throw 'Invalid test path'}
$acl=[Security.AccessControl.FileSecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl.SetOwner($sid)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
$stream=[IO.FileSystemAclExtensions]::Create($target,'CreateNew','Write','None',4096,'None',$acl)
$stream.Dispose()

