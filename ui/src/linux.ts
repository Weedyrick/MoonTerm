// Offline examples contain only command words, flags and subcommands.
// The shell retains completion of paths, aliases and arguments with Tab.
export type Suggestion = { text: string; detail: string; server?: boolean }
const commands = `
ls|List files and folders|-la:Details including hidden files|-lh:Details with readable sizes|-lt:Newest files first|-lah:Hidden files and readable sizes|-l:Long listing|-a:Include hidden entries|-d:List directories themselves|-R:Include subdirectories
cd|Change directory|..:Go up one level|-:Return to the previous directory|.:Stay in the current directory
pwd|Show your current directory|-P:Resolve symbolic links
cat|Print file contents|-n:Number each line|-s:Combine consecutive blank lines
less|Read text one screen at a time|-N:Display line numbers|-S:Clip long lines
more|Page through text
head|Read the start of a file|-n 20:Show the first 20 lines|-n 50:Show the first 50 lines
tail|Read the end of a file|-f:Follow new lines|-n 50:Show the last 50 lines|-F:Keep following after log rotation
grep|Find matching lines|-i:Ignore case|-n:Show line numbers|-in:Ignore case and number matches|-E:Use extended regular expressions|-F:Match literal text|-c:Count matching lines
find|Find files and directories|. -type f:Files below this folder|. -type d:Directories below this folder|. -maxdepth 1:Limit to this directory
du|Estimate disk space used|-sh:Total size in readable units|-h:Show readable sizes|-h --max-depth=1:Summarize one level of folders
df|Check free filesystem space|-h:Readable disk sizes|-i:Inode usage|-hT:Include filesystem types
free|Show memory and swap usage|-h:Use readable units|-m:Show sizes in MiB
top|Live process and CPU usage|-o %CPU:Sort by CPU usage
htop|Interactive process viewer
ps|Show running processes|aux:Processes with CPU and memory|-ef:Full process listing|-eo pid,comm:Show process IDs and names
uptime|Show uptime and load averages|-p:Show a readable duration|-s:Show boot time
date|Display the system clock|-u:Use UTC|-I:ISO calendar date
uname|Show kernel and system information|-a:All available system fields|-r:Kernel release|-m:Machine architecture
whoami|Show your current username
id|Display user and group IDs|-u:Numeric user ID|-un:Username|-Gn:Group names
man|Read a manual page|ls:Directory listing reference|grep:Text search reference|systemctl:Service manager reference
help|Show shell built-in help|cd:Directory navigation|read:Read a line|printf:Format output
which|Locate a command on PATH
type|Describe how the shell resolves a command|-a:Show all matches
command|Run or identify a command|-v:Show the resolved command name
clear|Clear the terminal display
history|Show shell history
echo|Print a line of text
printf|Print formatted text
mkdir|Create a directory|-p:Also create missing parents
touch|Create a file or update timestamps
cp|Copy files or directories|-i:Ask before replacing|-n:Skip existing files|-r:Copy a directory tree
mv|Move or rename files|-i:Ask before replacing|-n:Skip existing files
rm|Remove files|-i:Confirm each removal
rmdir|Remove empty directories
ln|Create a file link|-s:Create a symbolic link
readlink|Show the target of a symbolic link|-f:Resolve the full path
realpath|Print an absolute path
basename|Extract the filename from a path
dirname|Extract the directory from a path
file|Identify a file type|-b:Print just the type
stat|Show file metadata
tree|Show folders as a tree|-L 2:Limit output to two levels|-d:Only show folders
lsblk|Show block devices|-f:Include filesystem details
findmnt|List mounted filesystems
mount|List or mount filesystems
wc|Count words, characters or lines|-l:Count lines|-w:Count words|-c:Count bytes|-m:Count characters
sort|Sort lines|-n:Sort numbers|-h:Sort sizes like 1K and 1M|-u:Only show unique lines|-r:Reverse the order
uniq|Combine adjacent duplicate lines|-c:Count occurrences|-d:Only show duplicates
cut|Extract columns of text
paste|Join corresponding lines
tr|Translate characters
awk|Process structured text
sed|Transform text as a stream|-n:Only print requested lines|-E:Use extended regular expressions
rg|Search files with ripgrep|-n:Show line numbers|-i:Ignore case|-F:Match literal strings
fd|Find files by name
diff|Compare files line by line|-u:Unified comparison|-q:Only report whether files differ
cmp|Compare files byte by byte
comm|Compare two sorted files
tee|Copy standard input to a file
xargs|Build command arguments from input
column|Format text as columns|-t:Align text as a table
nl|Number lines of text
fold|Wrap long lines
split|Split a file into parts
strings|Print readable strings in a file
jq|Filter and format JSON|.:Pretty-print JSON|-r:Return plain text values
yq|Read and format YAML
nano|Edit text in the terminal
vi|Open the vi text editor
vim|Open the Vim editor
nvim|Open the Neovim editor
tar|Work with file archives|-tf:List archive contents|-tzf:List a gzip archive|-tvf:List archive contents with details
zip|Create ZIP archives
unzip|Read ZIP archives|-l:List archive contents|-t:Check archive integrity
gzip|Compress files|-l:Show compressed file details|-t:Check integrity
gunzip|Decompress gzip files
zcat|Print compressed text
zgrep|Search compressed text
xz|Work with XZ archives
bzip2|Compress files with bzip2
sha256sum|Calculate SHA-256 file checksums|-c:Verify a checksum list
sha512sum|Calculate SHA-512 file checksums
cksum|Print a file checksum and size
chmod|Change file permissions
chown|Change file ownership
chgrp|Change file group
umask|Show the default permission mask|-S:Show symbolic permissions
getfacl|View a file access control list
groups|Show group memberships
jobs|Show shell jobs|-l:Include process IDs
fg|Return a job to the foreground
bg|Resume a job in the background
wait|Wait for a job to finish
sleep|Wait for a duration
time|Measure a command's runtime
watch|Refresh a command's output|-n 2:Refresh every two seconds
vmstat|View memory and processor statistics
iostat|Show disk I/O and CPU statistics|-x:Extended statistics
lscpu|Show CPU details
nproc|Count available processors
hostname|Show the computer name
hostnamectl|Display system identity|status:Show system information
timedatectl|Inspect the clock and time zone|status:Show time and synchronization
systemctl|Inspect systemd services|status:Show service status|list-units --type=service:List loaded services|--failed:Show failed units|list-timers:Show scheduled timers|is-active:Check whether a unit is running|is-enabled:Check whether a unit starts at boot
journalctl|Read the systemd journal|-u:Select a service|-f:Follow new messages|-n 50:Read 50 recent entries|-b:Messages since boot|-p err:Show errors and more severe messages|--disk-usage:Show journal storage size
service|Inspect system services|--status-all:List service states
dmesg|Read kernel messages|-T:Readable timestamps
crontab|Manage scheduled tasks|-l:List your scheduled tasks
ip|Show network interfaces and routes|addr show:Show interface addresses|link show:Show network interfaces|route show:Show routing table|-s link:Interface statistics
ping|Check reachability of a host
curl|Transfer a URL|--help:Show available options|--version:Display version information
wget|Download a file
ssh|Open a secure shell
sftp|Open a secure file transfer session
scp|Copy a file over SSH
rsync|Synchronize files and directories|--dry-run:Preview changes without writing
tmux|Use terminal multiplexing|ls:List sessions
screen|Manage terminal screens|-ls:Show available screens
bash|Start the Bash shell|--version:Show the installed version
zsh|Start the Z shell
sh|Start a POSIX shell
fish|Start the fish shell
alias|Show or define a command alias
source|Read a shell script in the current shell
export|Mark a shell variable for export
exit|Exit this shell
sudo|Run a command as another user
apt|Manage Debian packages|list --installed:List installed packages|list --upgradable:Show available upgrades|search:Find packages|show:View a package description
apt-get|Manage Debian packages|--version:Show the installed version
dpkg|Manage Debian package files|-l:List installed packages
dnf|Manage RPM packages|list installed:List installed packages|info:Show package information
yum|Manage RPM packages|list installed:List installed packages
rpm|Inspect RPM packages|-qa:List installed packages
pacman|Manage Arch Linux packages|-Q:List installed packages
apk|Manage Alpine Linux packages|info:List installed packages
snap|Work with snap packages|list:List installed snaps
flatpak|Manage Flatpak apps|list:List installed apps
git|Work with a Git repository|status:Show working tree status|status --short:Compact status|diff:Show unstaged changes|diff --stat:Summarize changed files|log --oneline:Compact commit history|branch:List local branches|show:Show one commit
docker|Work with containers|ps:Show running containers|ps -a:Include stopped containers|images:List images|logs:Read container logs|stats:Live container resource usage|compose ps:List Compose services
podman|Work with containers|ps:List running containers|images:List local images|stats:Show container resource usage
kubectl|Work with Kubernetes|get pods:Show pods in the current namespace|get services:Show services in the current namespace|version:Client and cluster version
python3|Run Python 3|--version:Show the installed version
python|Run Python|--version:Show the installed version
pip|Manage Python packages|list:List installed packages|show:Describe a package
pip3|Manage Python 3 packages|list:List installed packages
node|Run Node.js|--version:Show the installed version
npm|Manage JavaScript packages|run:List project scripts|list --depth=0:Show direct dependencies|--version:Show the installed version
yarn|Manage JavaScript packages
pnpm|Manage JavaScript packages
cargo|Build and manage Rust projects|check:Check the current package|test:Run project tests
rustc|Compile Rust code
go|Work with Go projects|version:Show the installed version
make|Build project targets
cmake|Configure a CMake project
gcc|Compile C programs
g++|Compile C++ programs
java|Run Java applications
javac|Compile Java source
php|Run PHP scripts
ruby|Run Ruby scripts
perl|Run Perl scripts
sqlite3|Open the SQLite shell
psql|Open the PostgreSQL client
mysql|Open the MySQL client
cal|Show a calendar
bc|Calculate with arbitrary precision
seq|Print a sequence of numbers
tput|Query terminal capabilities
reset|Reinitialize a terminal
`
  .trim()
  .split('\n')
  .map((line) => {
    const [text, detail, ...options] = line.split('|')
    return {
      text,
      detail,
      options: options.map((option) => {
        const [suffix, help] = option.split(':')
        return { text: text + ' ' + suffix, detail: help }
      }),
    }
  })
export const commandNames = new Set(commands.map((item) => item.text))

// Keep only plain executable basenames. Never turn directory data into shell syntax.
export function validName(s: string) {
  return /^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,63}$/.test(s)
}
export function choices(prefix: string, server: string[] = []) {
  const word = prefix.split(' ')[0]
  const exact = commands.find((c) => c.text === word)
  const rows: Suggestion[] = []
  if (exact) rows.push(...exact.options.filter((o) => o.text.startsWith(prefix) && o.text !== prefix))
  if (!prefix.includes(' ')) {
    for (const c of commands)
      if (c.text.startsWith(prefix) && c.text !== prefix) rows.push({ text: c.text, detail: c.detail })
    for (const name of server) {
      if (rows.length >= 100) break
      if (name.startsWith(prefix) && name !== prefix && !commandNames.has(name) && validName(name))
        rows.push({ text: name, detail: 'Server command name', server: true })
    }
  }
  const description =
    exact?.options.find((item) => item.text === prefix)?.detail ??
    (exact && (prefix === word || rows.length > 0 || prefix === word + ' ') ? exact.detail : undefined)
  return { description, rows }
}
