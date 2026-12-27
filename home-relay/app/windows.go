//go:build windows

package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	howToRemove  = "Windows Settings > Apps > Shadow Relay, or shadow://relay."
	runKey       = `Software\Microsoft\Windows\CurrentVersion\Run`
	uninstallKey = `Software\Microsoft\Windows\CurrentVersion\Uninstall\ShadowRelay`
	entry        = "ShadowRelay"
	stopEvent    = `Local\ShadowRelayStop` // exists while the app runs; setting it asks the app to quit
)

func refused(err error) bool { return errors.Is(err, windows.WSAECONNREFUSED) }

func folder() string {
	dir, err := os.UserCacheDir() // %LocalAppData%
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "ShadowRelay")
}

func program() string {
	return filepath.Join(filepath.Dir(folder()), "Programs", "ShadowRelay", "ShadowRelay.exe")
}

func message(text string, style uint32) int32 {
	t, err := windows.UTF16PtrFromString(strings.ReplaceAll(text, "\x00", " "))
	if err != nil {
		return 0
	}
	caption, _ := windows.UTF16PtrFromString(title)
	answer, _ := windows.MessageBox(0, t, caption, style|windows.MB_SETFOREGROUND|windows.MB_TOPMOST)
	return answer
}

func ask(question string) error {
	const yes = 6
	if message(question, windows.MB_YESNO|windows.MB_ICONQUESTION|windows.MB_DEFBUTTON2) != yes {
		return errCancelled
	}
	return nil
}

func tell(text string)      { message(text, windows.MB_OK|windows.MB_ICONINFORMATION) }
func showProblem(err error) { message(err.Error(), windows.MB_OK|windows.MB_ICONWARNING) }

// noCode: opened without a code in its name. If it's installed, make sure it's running.
func noCode() error {
	if s, err := load(); err == nil {
		if _, err := os.Stat(program()); err == nil {
			if !running() {
				if err := exec.Command(program(), "run").Start(); err != nil {
					return err
				}
			}
			tell(fmt.Sprintf("This computer is linked to \"%s\" and Shadow Relay is running.\n\nRemove it any time: %s", printable(s.Account), howToRemove))
			return nil
		}
	}
	return problem{"This copy has no setup code in its name. Open shadow://relay in Shadow, choose Add a computer, and open the file it downloads without renaming it."}
}

func eventName() *uint16 {
	name, _ := windows.UTF16PtrFromString(stopEvent)
	return name
}

func running() bool {
	h, err := windows.OpenEvent(windows.SYNCHRONIZE, false, eventName())
	if err != nil {
		return false
	}
	_ = windows.CloseHandle(h)
	return true
}

func claimRun() (context.Context, func(), error) {
	event, err := windows.CreateEvent(nil, 1, 0, eventName())
	if err != nil { // ERROR_ALREADY_EXISTS too: another copy is running
		if event != 0 {
			_ = windows.CloseHandle(event)
		}
		return nil, nil, fmt.Errorf("already running: %w", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		_, _ = windows.WaitForSingleObject(event, windows.INFINITE)
		cancel()
	}()
	return ctx, cancel, nil // the handle goes when the program does
}

func stopRunning() error {
	h, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, eventName())
	if err != nil {
		return nil
	}
	_ = windows.SetEvent(h)
	_ = windows.CloseHandle(h)
	for deadline := time.Now().Add(15 * time.Second); running(); time.Sleep(100 * time.Millisecond) {
		if time.Now().After(deadline) {
			return errors.New("the running Shadow Relay did not close")
		}
	}
	return nil
}

func setValues(path string, texts map[string]string, numbers map[string]uint32) error {
	key, _, err := registry.CreateKey(registry.CURRENT_USER, path, registry.SET_VALUE)
	if err != nil {
		return err
	}
	var failures []error
	for name, value := range texts {
		failures = append(failures, key.SetStringValue(name, value))
	}
	for name, value := range numbers {
		failures = append(failures, key.SetDWordValue(name, value))
	}
	return errors.Join(append(failures, key.Close())...)
}

// install is for this Windows user only, so it needs no administrator.
func install(s settings) error {
	if err := copyProgram(program()); err != nil {
		return err
	}
	quoted := `"` + program() + `" `
	if err := errors.Join(
		s.save(),
		setValues(runKey, map[string]string{entry: quoted + "run"}, nil),
		setValues(uninstallKey, map[string]string{
			"DisplayName": title, "Publisher": "Shadow", "DisplayIcon": program(), "InstallLocation": filepath.Dir(program()),
			"UninstallString": quoted + "uninstall", "QuietUninstallString": quoted + "uninstall --yes",
		}, map[string]uint32{"NoModify": 1, "NoRepair": 1}),
	); err != nil {
		return err
	}
	return exec.Command(program(), "run").Start()
}

func missing(err error) bool {
	return errors.Is(err, fs.ErrNotExist) || errors.Is(err, registry.ErrNotExist)
}

// remove deletes everything install made. A running program can't be deleted, but it can be moved
// away, and Windows clears the temporary folder.
func remove(bool) error {
	var failures []error
	if key, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.SET_VALUE); err == nil {
		if err := key.DeleteValue(entry); err != nil && !missing(err) {
			failures = append(failures, err)
		}
		_ = key.Close()
	}
	if err := registry.DeleteKey(registry.CURRENT_USER, uninstallKey); err != nil && !missing(err) {
		failures = append(failures, err)
	}
	moved := filepath.Join(os.TempDir(), fmt.Sprintf("ShadowRelay-removed-%d.exe", time.Now().UnixNano()))
	if err := os.Rename(program(), moved); err != nil && !missing(err) {
		failures = append(failures, err)
	}
	return errors.Join(append(failures, os.RemoveAll(filepath.Dir(program())), os.RemoveAll(folder()))...)
}
