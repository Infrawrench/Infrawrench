// After replacing a v2 bundle, Squirrel spawns the new bundle's ShipIt with
// ___launch___ and the absolute app path. Only accept our own containing app.
// The v2 process has already verified the signature and installed the update.
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sysexits.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
  if (argc != 3 || strcmp(argv[1], "___launch___") != 0 || argv[2][0] != '/')
    return EX_USAGE;

  char path[PATH_MAX], executable[PATH_MAX], app[PATH_MAX];
  uint32_t size = sizeof(path);
  if (_NSGetExecutablePath(path, &size) != 0 || !realpath(path, executable) ||
      !realpath(argv[2], app))
    return EX_NOINPUT;

  const char suffix[] = "/Contents/Frameworks/Squirrel.framework/Versions/A/Squirrel";
  size_t n = strlen(app);
  if (n < 5 || strcmp(app + n - 4, ".app") != 0 ||
      strncmp(executable, app, n) != 0 || strcmp(executable + n, suffix) != 0)
    return EX_USAGE;

  execl("/usr/bin/open", "open", "-a", app, (char *)NULL);
  return EX_OSERR;
}
