import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

// The temp folder may be named otherwise than git and realpath name it: by its short (8.3) name
// on Windows, C:\Users\RUNNER~1\… for C:\Users\runneradmin\…, and through a symbolic link on
// macOS, /var/folders/… for /private/var/folders/…. A test comparing paths would see two names
// for one folder: every temp folder of the tests is made under its real name instead.
const real = realpathSync.native(tmpdir());
process.env.TMPDIR = real;
process.env.TMP = real;
process.env.TEMP = real;
