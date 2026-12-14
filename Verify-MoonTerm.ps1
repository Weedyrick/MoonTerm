# PowerShell 7. Check both CMS authentication and the image digest without trusting a new root.
[CmdletBinding()]
param([string]$Path=(Join-Path $PSScriptRoot 'MoonTerm.exe'),
      [string]$Certificate=(Join-Path $PSScriptRoot 'MoonTerm-Publisher.cer'))
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security.Cryptography.Pkcs
Add-Type -AssemblyName System.Formats.Asn1
$bytes=[IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Path).Path)
$pe=[BitConverter]::ToInt32($bytes,0x3c)
if([BitConverter]::ToUInt32($bytes,$pe) -ne 0x4550){throw 'Missing PE header.'}
$optional=$pe+24
if([BitConverter]::ToUInt16($bytes,$optional) -ne 0x20b){throw 'Expected PE32+ image.'}
$checksum=$optional+64
$directory=$optional+112+8*4
$offset=[BitConverter]::ToInt32($bytes,$directory)
$length=[BitConverter]::ToInt32($bytes,$directory+4)
if($offset -le $directory+8 -or $offset+$length -ne $bytes.Length){throw 'Invalid certificate table.'}
$cmsSize=[BitConverter]::ToInt32($bytes,$offset)-8
if($cmsSize -le 0 -or $cmsSize+8 -gt $length){throw 'Invalid CMS length.'}
$encoded=[byte[]]::new($cmsSize)
[Array]::Copy($bytes,$offset+8,$encoded,0,$cmsSize)
$cms=[System.Security.Cryptography.Pkcs.SignedCms]::new()
$cms.Decode($encoded)
$cms.CheckSignature($true)
if($cms.SignerInfos.Count -ne 1){throw 'Expected one signer.'}
$signer=$cms.SignerInfos[0].Certificate
$expected=[System.Security.Cryptography.X509Certificates.X509Certificate2]::new((Resolve-Path -LiteralPath $Certificate).Path)
if($signer.Thumbprint -ne $expected.Thumbprint){throw 'Unexpected signer.'}
if($cms.ContentInfo.ContentType.Value -ne '1.3.6.1.4.1.311.2.1.4'){throw 'Not an Authenticode signature.'}
$reader=[System.Formats.Asn1.AsnReader]::new([ReadOnlyMemory[byte]]::new($cms.ContentInfo.Content),[System.Formats.Asn1.AsnEncodingRules]::BER)
$outer=$reader.ReadSequence()
$null=$outer.ReadEncodedValue()
$info=$outer.ReadSequence()
if($info.ReadSequence().ReadObjectIdentifier() -ne '2.16.840.1.101.3.4.2.1'){throw 'Expected SHA-256.'}
$claimed=[Convert]::ToHexString($info.ReadOctetString())
$hash=[Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
try {
  $hash.AppendData($bytes,0,$checksum)
  $hash.AppendData($bytes,$checksum+4,$directory-$checksum-4)
  $hash.AppendData($bytes,$directory+8,$offset-$directory-8)
  $computed=[Convert]::ToHexString($hash.GetHashAndReset())
} finally { $hash.Dispose() }
if($computed -ne $claimed){throw 'Image digest mismatch.'}
[PSCustomObject]@{
  Signature='Verified'
  ImageSHA256=$computed
  FileSHA256=(Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash
  Subject=$signer.Subject
  Thumbprint=$signer.Thumbprint
  WindowsTrust=(Get-AuthenticodeSignature -LiteralPath $Path).StatusMessage
}

