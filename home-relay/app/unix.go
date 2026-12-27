//go:build !windows

package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
)

const label = "studio.clays.shadow-relay"

var howToRemove = "run `\"" + program() + "\" uninstall`, or remove it at shadow://relay."

func refused(err error) bool { return errors.Is(err, syscall.ECONNREFUSED) }

func folder() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "ShadowRelay")
}

func program() string { return filepath.Join(folder(), "shadow-relay") }

func ask(question string) error {
	tty, err := os.Open("/dev/tty")
	if err != nil {
		return problem{"There's no terminal to ask in. Add --yes to agree without being asked."}
	}
	defer tty.Close()
	fmt.Printf("\n%s\n\n[y/N] ", question)
	answer, _ := bufio.NewReader(tty).ReadString('\n')
	if a := strings.ToLower(strings.TrimSpace(answer)); a != "y" && a != "yes" {
		return errCancelled
	}
	return nil
}

func tell(text string)      { fmt.Printf("\n%s\n", text) }
func showProblem(err error) { fmt.Fprintf(os.Stderr, "\n%s\n", err) }

func noCode() error {
	return problem{"Usage: shadow-relay link <code> | run | uninstall\nGet a code at shadow://relay in Shadow (Add a computer)."}
}

func claimRun() (context.Context, func(), error) {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	return ctx, stop, nil
}

func quiet(name string, args ...string) error {
	out, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %w: %s", name, strings.Join(args, " "), err, strings.TrimSpace(string(out)))
	}
	return nil
}

func write(path, text string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(text), 0o644)
}

func gone(path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// ---- starting by itself: launchd on macOS, systemd on Linux (the user's own, or the system's for root)

func plist() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "Library", "LaunchAgents", label+".plist")
}

func domain() string { return fmt.Sprintf("gui/%d", os.Getuid()) }

func unit() string {
	if os.Getuid() == 0 {
		return "/etc/systemd/system/shadow-relay.service"
	}
	return filepath.Join(filepath.Dir(folder()), "systemd", "user", "shadow-relay.service")
}

func systemctl(args ...string) error {
	if os.Getuid() != 0 {
		args = append([]string{"--user"}, args...)
	}
	return quiet("systemctl", args...)
}

var xml = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")

func install(s settings) error {
	if err := errors.Join(copyProgram(program()), s.save()); err != nil {
		return err
	}
	if runtime.GOOS == "darwin" {
		// Restarted after a crash, but not after it leaves by itself (removed from the account).
		if err := write(plist(), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>`+label+`</string>
<key>ProgramArguments</key><array><string>`+xml.Replace(program())+`</string><string>run</string></array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ProcessType</key><string>Background</string>
</dict></plist>
`); err != nil {
			return err
		}
		return quiet("launchctl", "bootstrap", domain(), plist())
	}
	wanted := "default.target"
	if os.Getuid() == 0 {
		wanted = "multi-user.target"
	}
	if err := write(unit(), `[Unit]
Description=Shadow Relay
Wants=network-online.target
After=network-online.target

[Service]
ExecStart="`+strings.ReplaceAll(program(), "%", "%%")+`" run
Restart=on-failure
RestartSec=5

[Install]
WantedBy=`+wanted+`
`); err != nil {
		return err
	}
	if err := errors.Join(systemctl("daemon-reload"), systemctl("enable", "--now", "shadow-relay.service")); err != nil {
		tell("Installed, but systemd isn't available to start it. Keep this running yourself: \"" + program() + "\" run")
		return nil
	}
	if os.Getuid() != 0 {
		_ = quiet("loginctl", "enable-linger") // keep running while nobody is signed in, where allowed
	}
	return nil
}

func stopRunning() error {
	if runtime.GOOS == "darwin" {
		_ = quiet("launchctl", "bootout", domain()+"/"+label)
	} else {
		_ = systemctl("stop", "shadow-relay.service")
	}
	return nil // nothing was running, most likely
}

// remove deletes everything install made. `running`: called by the running program itself, which then exits.
func remove(running bool) error {
	var failures []error
	if runtime.GOOS == "darwin" {
		failures = append(failures, gone(plist()))
	} else {
		_ = systemctl("disable", "shadow-relay.service")
		failures = append(failures, gone(unit()))
		if !running {
			_ = systemctl("daemon-reload")
		}
	}
	return errors.Join(append(failures, os.RemoveAll(folder()))...)
}
