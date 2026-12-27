// The home app: links this computer to a Shadow account, so that account can browse through this
// computer's internet connection. It dials out to Shadow and stays connected; nothing listens here,
// so there are no ports to forward.
//
//	ShadowRelay-<code>.exe        Windows: asks, installs itself, runs in the background
//	shadow-relay link <code>      macOS, Linux: the same, in a terminal (Shadow's one-line install runs it)
//	shadow-relay run              what starts at sign-in
//	shadow-relay uninstall
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"
)

const title = "Shadow Relay"

// origin is Shadow's login site, set when the image is built.
var origin = "https://login.clays.studio"

var errCancelled = errors.New("cancelled")

// settings is what this computer keeps: its key, and who it is linked to.
type settings struct {
	Key     string `json:"key"`
	Account string `json:"account"`
}

func settingsFile() string { return filepath.Join(folder(), "relay.json") }

func (s settings) save() error {
	data, err := json.Marshal(s)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(folder(), 0o700); err != nil {
		return err
	}
	file := settingsFile()
	if err := os.WriteFile(file+".new", data, 0o600); err != nil {
		return err
	}
	return os.Rename(file+".new", file)
}

func load() (s settings, err error) {
	data, err := os.ReadFile(settingsFile())
	if err != nil {
		return s, err
	}
	if err = json.Unmarshal(data, &s); err == nil && s.Key == "" {
		err = errors.New("no key")
	}
	return
}

// The code is in the download's name. Browsers may add " (1)", and people may type it.
var codeInName = regexp.MustCompile(`(?i)ShadowRelay-([a-z2-7]{10})(?:[^a-z2-7]|$)`)
var codeAlone = regexp.MustCompile(`^[a-z2-7]{10}$`)

func findCode(args []string, self string) string {
	for _, a := range args {
		if a = strings.ToLower(strings.TrimSpace(a)); codeAlone.MatchString(a) {
			return a
		}
	}
	if m := codeInName.FindStringSubmatch(filepath.Base(self)); m != nil {
		return strings.ToLower(m[1])
	}
	return ""
}

func printable(text string) string {
	return strings.Map(func(r rune) rune {
		if r < ' ' || r > '~' || r == '"' {
			return '?'
		}
		return r
	}, text)
}

func host() string { return strings.TrimPrefix(strings.TrimPrefix(origin, "https://"), "http://") }

func consent(account string) string {
	return fmt.Sprintf("Let the Shadow account \"%s\" browse through this computer's internet connection?\n\n"+
		"Websites will see this home's address for whatever that account opens in Shadow. It can't see your files, "+
		"your screen or other devices here.\n\n"+
		"Choose Yes only if it's your account and you got this from %s yourself.", printable(account), host())
}

func link(code string, yes bool) error {
	ctx := context.Background()
	o, err := readOffer(ctx, code)
	if err != nil {
		return err
	}
	if !yes {
		if err := ask(consent(o.Account)); err != nil {
			return err
		}
	}
	old, _ := load()
	s, err := claim(ctx, code)
	if err != nil {
		return err
	}
	if err := errors.Join(stopRunning(), install(s)); err != nil {
		_ = sayGoodbye(s.Key) // don't leave a computer in the account that never connects
		return fmt.Errorf("install: %w", err)
	}
	if old.Key != "" {
		_ = sayGoodbye(old.Key) // linked before: that entry is this same computer
	}
	if yes && runtime.GOOS == "windows" {
		return nil // nobody is there to close a message box
	}
	tell(fmt.Sprintf("This computer is linked to \"%s\".\n\nShadow browses through it whenever it's on and awake. "+
		"Remove it any time: %s", printable(s.Account), howToRemove))
	return nil
}

func run() error {
	s, err := load()
	if err != nil {
		return problem{"This computer isn't linked yet. Open shadow://relay in Shadow and choose Add a computer."}
	}
	ctx, release, err := claimRun()
	if err != nil {
		return err
	}
	defer release()
	if errors.Is(stayLinked(ctx, s.Key, &guard{}), errRemoved) {
		return remove(true)
	}
	return nil
}

func uninstall(yes bool) error {
	if !yes {
		if err := ask("Remove Shadow Relay from this computer?"); err != nil {
			return err
		}
	}
	if s, err := load(); err == nil {
		_ = sayGoodbye(s.Key)
	}
	if err := errors.Join(stopRunning(), remove(false)); err != nil {
		return err
	}
	if !yes {
		tell("Shadow Relay is removed.")
	}
	return nil
}

// copyProgram puts this program at `to`, retrying while an old copy is still closing.
func copyProgram(to string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if a, e1 := os.Stat(self); e1 == nil {
		if b, e2 := os.Stat(to); e2 == nil && os.SameFile(a, b) {
			return nil
		}
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o700); err != nil {
		return err
	}
	from, err := os.Open(self)
	if err != nil {
		return err
	}
	defer from.Close()
	fresh, err := os.OpenFile(to+".new", os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o700)
	if err != nil {
		return err
	}
	_, err = io.Copy(fresh, from)
	if err = errors.Join(err, fresh.Close()); err != nil {
		return err
	}
	for try := 0; ; try++ {
		if err = os.Rename(to+".new", to); err == nil || try == 20 {
			return err
		}
		time.Sleep(250 * time.Millisecond)
	}
}

func main() {
	args := os.Args[1:]
	yes := slices.Contains(args, "--yes")
	args = slices.DeleteFunc(args, func(a string) bool { return a == "--yes" })
	command := ""
	if len(args) > 0 {
		command = args[0]
	}
	var err error
	switch command {
	case "run":
		err = run()
	case "uninstall":
		err = uninstall(yes)
	default:
		self, _ := os.Executable()
		if code := findCode(args, self); code != "" {
			err = link(code, yes)
		} else {
			err = noCode()
		}
	}
	if errors.Is(err, errCancelled) {
		os.Exit(1)
	}
	if err != nil {
		if command == "run" {
			fmt.Fprintln(os.Stderr, err)
		} else {
			showProblem(err)
		}
		os.Exit(1)
	}
}
