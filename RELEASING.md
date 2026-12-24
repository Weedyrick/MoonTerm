# Preparing a MoonTerm release

Use the Windows x64 build machine and a clean Git checkout. A normal source build needs no signing certificate. These steps are for the maintainer who already has a signing certificate in the Windows Personal store.

## Prepare and sign

1. Set the same version in the desktop and UI manifests, lockfiles, guide heading and README download section. The UI labels use the version in `ui/package.json`. Run `node ui/check-version.mjs` from the project root, review the changes and run the tests.
2. In PowerShell 7, set `$thumbprint` to the public thumbprint of the intended code signing certificate. Keep the private key in the local certificate store.
3. Build from the project root.

```powershell
.\Build.ps1 -RestoreUi -Test -VersionedRelease -SigningThumbprint $thumbprint
```

The script builds the disposable test client first. After the tests pass it builds and signs the shipping EXE without the test feature. The signed output goes in `release\<version>`. Verify the EXE using the script in that folder, test startup, and record the results and lowercase SHA-256 digest in `TEST-RESULTS.md`.

## Package both downloads

Commit the reviewed project files. Check that generated profiles, API keys, private keys, signing material, local runtimes and test output stay out of Git. From the clean checkout run

```powershell
.\Package-Release.ps1 -SigningThumbprint $thumbprint
```

The command checks the publisher and recorded EXE hash. It archives the current Git commit and creates four files under `release\<version>\assets`.

| File | Purpose |
| --- | --- |
| `MoonTerm.exe` | Standalone signed Windows x64 executable |
| `MoonTerm-<version>-win-x64.zip` | The identical executable with verification files, documentation and notices |
| `MoonTerm-<version>-source.zip` | Source snapshot of the release commit |
| `SHA256SUMS.txt` | SHA-256 digests of the three downloads |

The checksum inside the portable ZIP covers its EXE. The separate release checksum covers all three downloads. The packager leaves existing asset folders intact and does not upload anything.

## Publish a reviewed release

Verify the repository owner, intended visibility and release commit before publishing. Check the executable and archive contents for local paths, secrets, personal data and test artifacts. Scan the final downloads and verify their SHA-256 hashes. Tag the reviewed commit with the matching version. Attach only the reviewed files, clearly label unsigned builds, and test each public link after publishing. Never change visibility as part of packaging.
