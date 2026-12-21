// get-claude-usage replaces the plugin's bash script. Output is the same KEY=value contract the widget parses.
package main

import (
	"bufio"
	"bytes"
	"encoding/gob"
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	usageCacheTTL = 90 * time.Second
	// After a 429, skip the API until the backoff expires; polling through it keeps the limit active.
	usageBackoffMin = 2 * time.Minute
	usageBackoffMax = 30 * time.Minute
	cacheVersion    = 4
	litellmURL      = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"
)

var (
	home      = os.Getenv("HOME")
	claudeDir = filepath.Join(home, ".claude")
	jsonOpts  = json.JoinOptions(jsontext.AllowDuplicateNames(true), jsontext.AllowInvalidUTF8(true))
)

// --- transcript records ---

type rec struct {
	Date    string
	Model   string
	In      int64
	Out     int64
	CR      int64
	CW      int64
	CW1h    int64 // part of CW written with the 1h TTL
	Session string
	Project string // set from the file at aggregation time, not cached
	Key     string // "" = no identity, never deduplicated
}

func (r *rec) total() int64 { return r.In + r.Out + r.CR + r.CW }

type line struct {
	Type      string  `json:"type"`
	Timestamp *string `json:"timestamp"`
	SessionID *string `json:"sessionId"`
	Cwd       *string `json:"cwd"`
	RequestID any     `json:"requestId"`
	Message   struct {
		ID    any     `json:"id"`
		Model *string `json:"model"`
		Usage struct {
			In  *float64 `json:"input_tokens"`
			Out *float64 `json:"output_tokens"`
			CR  *float64 `json:"cache_read_input_tokens"`
			CW  *float64 `json:"cache_creation_input_tokens"`
			TTL struct {
				CW1h *float64 `json:"ephemeral_1h_input_tokens"`
			} `json:"cache_creation"`
		} `json:"usage"`
	} `json:"message"`
}

func num(p *float64) int64 {
	if p == nil {
		return 0
	}
	return int64(*p)
}

func strOr(p *string, def string) string {
	if p == nil {
		return def
	}
	return *p
}

// localDate mirrors the jq: first 19 chars as UTC, mapped to the local calendar date.
func localDate(ts string) string {
	if len(ts) >= 19 {
		if t, err := time.ParseInLocation("2006-01-02T15:04:05", ts[:19], time.UTC); err == nil {
			return t.Local().Format("2006-01-02")
		}
	}
	if len(ts) >= 10 {
		return ts[:10]
	}
	return "1970-01-01"
}

var assistantMarker = []byte(`"assistant"`)

func parseLine(b []byte) (rec, string, bool) {
	if !bytes.Contains(b, assistantMarker) {
		return rec{}, "", false
	}
	var l line
	if json.Unmarshal(b, &l, jsonOpts) != nil || l.Type != "assistant" {
		return rec{}, "", false
	}
	r := rec{
		Date:    localDate(strOr(l.Timestamp, "")),
		Model:   strOr(l.Message.Model, "unknown"),
		In:      num(l.Message.Usage.In),
		Out:     num(l.Message.Usage.Out),
		CR:      num(l.Message.Usage.CR),
		CW:      num(l.Message.Usage.CW),
		CW1h:    num(l.Message.Usage.TTL.CW1h),
		Session: strOr(l.SessionID, "unknown"),
	}
	id, _ := l.Message.ID.(string)
	req, _ := l.RequestID.(string)
	if id != "" && req != "" {
		r.Key = id + "\x00" + req
	}
	return r, strOr(l.Cwd, ""), true
}

// --- per-file incremental cache ---

type fileEntry struct {
	Size   int64
	ModNs  int64
	Offset int64 // bytes consumed up to the last complete line
	Recs   []rec
	Cwd    string
}

type fileCache struct {
	Version int
	Zone    string
	Files   map[string]*fileEntry
}

func zoneKey() string {
	l, _ := os.Readlink("/etc/localtime")
	return os.Getenv("TZ") + "|" + l
}

func cachePath(projDir string) string {
	base := os.Getenv("XDG_CACHE_HOME")
	if base == "" {
		base = filepath.Join(home, ".cache")
	}
	name := strings.NewReplacer("/", "_").Replace(strings.TrimPrefix(projDir, "/"))
	return filepath.Join(base, "claude-usage", name+".gob")
}

func loadCache(path string) *fileCache {
	c := &fileCache{Version: cacheVersion, Zone: zoneKey(), Files: map[string]*fileEntry{}}
	if os.Getenv("CLAUDE_USAGE_NO_CACHE") != "" {
		return c
	}
	f, err := os.Open(path)
	if err != nil {
		return c
	}
	defer f.Close()
	var old fileCache
	if gob.NewDecoder(bufio.NewReaderSize(f, 1<<20)).Decode(&old) != nil || old.Version != cacheVersion || old.Zone != c.Zone || old.Files == nil {
		return c
	}
	return &old
}

func saveCache(path string, c *fileCache) {
	if os.Getenv("CLAUDE_USAGE_NO_CACHE") != "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	tmp := fmt.Sprintf("%s.%d.tmp", path, os.Getpid())
	f, err := os.Create(tmp)
	if err != nil {
		return
	}
	w := bufio.NewWriterSize(f, 1<<20)
	if gob.NewEncoder(w).Encode(c) != nil || w.Flush() != nil || f.Close() != nil {
		f.Close()
		os.Remove(tmp)
		return
	}
	if os.Rename(tmp, path) != nil {
		os.Remove(tmp)
	}
}

// scanFile parses from e.Offset onward; a line without a trailing newline is left for next time.
// want is the encoded project dir, used to spot the session's launch cwd.
func scanFile(path, want string, e *fileEntry) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	if e.Offset > 0 {
		if _, err := f.Seek(e.Offset, io.SeekStart); err != nil {
			return err
		}
	}
	r := bufio.NewReaderSize(f, 1<<20)
	var long []byte
	for {
		chunk, err := r.ReadSlice('\n')
		if err == bufio.ErrBufferFull {
			long = append(long, chunk...)
			continue
		}
		if err != nil {
			return nil // EOF; partial tail not consumed
		}
		b := chunk
		if long != nil {
			b = append(long, chunk...)
			long = nil
		}
		e.Offset += int64(len(b))
		if rc, cwd, ok := parseLine(b); ok {
			e.Recs = append(e.Recs, rc)
			if e.Cwd == "" && encodeDir(cwd) == want {
				e.Cwd = cwd
			}
		}
	}
}

type fileRecs struct {
	project string
	recs    []rec
}

// encodeDir mirrors how Claude Code names project dirs: every non-alphanumeric byte becomes '-'.
func encodeDir(cwd string) string {
	b := []byte(cwd)
	for i, c := range b {
		if !('a' <= c && c <= 'z' || 'A' <= c && c <= 'Z' || '0' <= c && c <= '9') {
			b[i] = '-'
		}
	}
	return string(b)
}

func topDir(projDir, path string) string {
	rel, _ := filepath.Rel(projDir, path)
	dir, _, _ := strings.Cut(rel, string(filepath.Separator))
	return dir
}

// projectName labels a project dir by its launch cwd; worktree sessions count toward their repo.
func projectName(cwd, dir string) string {
	if cwd == "" {
		return dir
	}
	if cwd == home {
		return "~"
	}
	if i := strings.Index(cwd, "/.claude/worktrees/"); i >= 0 {
		cwd = cwd[:i]
	}
	return strings.NewReplacer(",", "_", "=", "_").Replace(filepath.Base(cwd))
}

func collectRecords(projDir string) []fileRecs {
	cp := cachePath(projDir)
	cache := loadCache(cp)

	var paths []string
	_ = filepath.WalkDir(projDir, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.HasSuffix(p, ".jsonl") {
			paths = append(paths, p)
		}
		return nil
	})
	sort.Strings(paths)

	next := make(map[string]*fileEntry, len(paths))
	var todo []string
	for _, p := range paths {
		st, err := os.Stat(p)
		if err != nil {
			continue
		}
		e := cache.Files[p]
		switch {
		case e != nil && e.Size == st.Size() && e.ModNs == st.ModTime().UnixNano():
		case e != nil && st.Size() >= e.Offset:
			e.Size, e.ModNs = st.Size(), st.ModTime().UnixNano()
			todo = append(todo, p)
		default:
			e = &fileEntry{Size: st.Size(), ModNs: st.ModTime().UnixNano()}
			todo = append(todo, p)
		}
		next[p] = e
	}

	if len(todo) > 0 {
		var wg sync.WaitGroup
		ch := make(chan string)
		for range runtime.NumCPU() {
			wg.Go(func() {
				for p := range ch {
					e := next[p]
					saved := *e
					if scanFile(p, topDir(projDir, p), e) != nil {
						*e = saved
						e.Size = -1 // force a rescan next run
					}
				}
			})
		}
		for _, p := range todo {
			ch <- p
		}
		close(ch)
		wg.Wait()
	}

	if len(todo) > 0 || len(next) != len(cache.Files) {
		cache.Files = next
		saveCache(cp, cache)
	}

	cwds := map[string]string{}
	for _, p := range paths {
		if e := next[p]; e != nil && e.Cwd != "" {
			cwds[topDir(projDir, p)] = e.Cwd
		}
	}
	labels := map[string]string{}
	for _, p := range paths {
		d := topDir(projDir, p)
		labels[d] = projectName(cwds[d], d)
	}
	out := make([]fileRecs, 0, len(paths))
	for _, p := range paths {
		if e := next[p]; e != nil {
			out = append(out, fileRecs{labels[topDir(projDir, p)], e.Recs})
		}
	}
	return out
}

// dedupe mirrors the awk: streamed/resumed copies of one message keep per-counter maxima and the earliest billed date.
func dedupe(files []fileRecs) []rec {
	keyed := map[string]int{}
	var out []rec
	for _, f := range files {
		for _, r := range f.recs {
			r.Project = f.project
			if r.Key == "" {
				out = append(out, r)
				continue
			}
			i, ok := keyed[r.Key]
			if !ok {
				keyed[r.Key] = len(out)
				out = append(out, r)
				continue
			}
			p := &out[i]
			cur := r
			if r.total() == 0 || (p.total() > 0 && p.Date <= r.Date) {
				cur.Date, cur.Model, cur.Session, cur.Project = p.Date, p.Model, p.Session, p.Project
			}
			cur.In, cur.Out, cur.CR, cur.CW = max(p.In, r.In), max(p.Out, r.Out), max(p.CR, r.CR), max(p.CW, r.CW)
			cur.CW1h = max(p.CW1h, r.CW1h)
			*p = cur
		}
	}
	return out
}

// --- pricing ---

type price struct {
	Input      float64 `json:"input"`
	Output     float64 `json:"output"`
	CacheRead  float64 `json:"cache_read"`
	CacheWrite float64 `json:"cache_write"`
}

type pricing struct {
	Updated    string           `json:"updated"`
	Models     map[string]price `json:"models"`
	USDEURRate float64          `json:"usd_eur_rate,omitempty"`
}

// cacheWriteCost: CacheWrite is the 5m rate; 1h writes cost twice the input rate.
func (p price) cacheWriteCost(r *rec) float64 {
	return float64(r.CW-r.CW1h)*p.CacheWrite + float64(r.CW1h)*2*p.Input
}

var modelKeyRe = regexp.MustCompile(`^claude-[a-z]+-[0-9]+-[0-9]+$`)

func (pr *pricing) price(fam string) (price, bool) {
	if pr == nil {
		return price{}, false
	}
	p, ok := pr.Models[fam]
	return p, ok
}

func httpGet(url string, timeout time.Duration) ([]byte, error) {
	c := http.Client{Timeout: timeout}
	resp, err := c.Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	return io.ReadAll(resp.Body)
}

func refreshPricing(path, today string) *pricing {
	raw, err := httpGet(litellmURL, 10*time.Second)
	if err != nil {
		return nil
	}
	var all map[string]struct {
		In  *float64 `json:"input_cost_per_token"`
		Out float64  `json:"output_cost_per_token"`
		CR  float64  `json:"cache_read_input_token_cost"`
		CW  float64  `json:"cache_creation_input_token_cost"`
	}
	if json.Unmarshal(raw, &all, jsonOpts) != nil {
		return nil
	}
	best := map[string]string{}
	for k, v := range all {
		if !modelKeyRe.MatchString(k) || v.In == nil || *v.In <= 0 {
			continue
		}
		fam := strings.Split(k, "-")[1]
		if k > best[fam] {
			best[fam] = k
		}
	}
	if len(best) == 0 {
		return nil
	}
	p := &pricing{Updated: today, Models: map[string]price{}}
	for fam, k := range best {
		v := all[k]
		p.Models[fam] = price{*v.In, v.Out, v.CR, v.CW}
	}
	if raw, err := httpGet("https://api.frankfurter.app/latest?from=USD&to=EUR", 5*time.Second); err == nil {
		var fx struct {
			Rates struct{ EUR float64 } `json:"rates"`
		}
		if json.Unmarshal(raw, &fx, jsonOpts) == nil {
			p.USDEURRate = fx.Rates.EUR
		}
	}
	if b, err := json.Marshal(p); err == nil {
		writeAtomic(path, b)
	}
	return p
}

func loadPricing(today string) *pricing {
	path := filepath.Join(claudeDir, "pricing-cache.json")
	var p pricing
	if b, err := os.ReadFile(path); err == nil && json.Unmarshal(b, &p, jsonOpts) == nil {
		if p.Updated == today {
			return &p
		}
		if np := refreshPricing(path, today); np != nil {
			return np
		}
		return &p
	}
	return refreshPricing(path, today)
}

func writeAtomic(path string, b []byte) {
	tmp := fmt.Sprintf("%s.%d.tmp", path, os.Getpid())
	if os.WriteFile(tmp, b, 0o600) != nil || os.Rename(tmp, path) != nil {
		os.Remove(tmp)
	}
}

// --- aggregation ---

type dates struct {
	today, weekStart, monthStart string
	week                         [7]string
}

func calendar(now time.Time) dates {
	d := dates{today: now.Format("2006-01-02"), monthStart: now.Format("2006-01-") + "01"}
	dow := (int(now.Weekday()) + 6) % 7 // Monday = 0
	ws := now.AddDate(0, 0, -dow)
	d.weekStart = ws.Format("2006-01-02")
	for i := range 7 {
		d.week[i] = ws.AddDate(0, 0, i).Format("2006-01-02")
	}
	return d
}

type stats struct {
	weekTokens, weekMsgs, monthTokens int64
	weekSessions                      int
	daily                             [7]int64
	dailyCost                         [7]float64
	todayCost, weekCost, monthCost    float64
	weekModels                        map[string]int64
	periods                           [3]bucket // today, week, month
}

// bucket splits a period by token kind (input, output, cache read, cache write) and cost per model family.
type bucket struct {
	tok         [4]int64
	cost        [4]float64
	modelCost   map[string]float64
	projectCost map[string]float64
}

func (b *bucket) merge(o *bucket) {
	for k := range 4 {
		b.tok[k] += o.tok[k]
		b.cost[k] += o.cost[k]
	}
	for m, v := range o.modelCost {
		b.modelCost[m] += v
	}
	for m, v := range o.projectCost {
		b.projectCost[m] += v
	}
}

func family(model string) string {
	parts := strings.Split(model, "-")
	if len(parts) >= 3 && parts[0] == "claude" {
		return parts[1]
	}
	return model
}

func aggregate(recs []rec, d dates, pr *pricing) stats {
	s := stats{weekModels: map[string]int64{}}
	for i := range s.periods {
		s.periods[i].modelCost = map[string]float64{}
		s.periods[i].projectCost = map[string]float64{}
	}
	dayIdx := map[string]int{}
	for i, dt := range d.week {
		dayIdx[dt] = i
	}
	sessions := map[string]struct{}{}
	for i := range recs {
		r := &recs[i]
		t := r.total()
		fam := family(r.Model)
		di, inWeek := dayIdx[r.Date]
		if inWeek {
			s.daily[di] += t
		}
		if r.Date >= d.weekStart {
			s.weekModels[fam] += t
			s.weekTokens += t
			s.weekMsgs++
			sessions[r.Session] = struct{}{}
		}
		if r.Date >= d.monthStart {
			s.monthTokens += t
		}
		tok := [4]int64{r.In, r.Out, r.CR, r.CW}
		var bc [4]float64
		p, priced := pr.price(fam)
		if priced {
			bc = [4]float64{float64(r.In) * p.Input, float64(r.Out) * p.Output, float64(r.CR) * p.CacheRead, p.cacheWriteCost(r)}
		}
		for pi, in := range [3]bool{r.Date == d.today, r.Date >= d.weekStart, r.Date >= d.monthStart} {
			if !in {
				continue
			}
			b := &s.periods[pi]
			for k := range 4 {
				b.tok[k] += tok[k]
				b.cost[k] += bc[k]
			}
			if priced {
				b.modelCost[fam] += bc[0] + bc[1] + bc[2] + bc[3]
				b.projectCost[r.Project] += bc[0] + bc[1] + bc[2] + bc[3]
			}
		}
		if priced {
			c := bc[0] + bc[1] + bc[2] + bc[3]
			if inWeek {
				s.dailyCost[di] += c
			}
			if r.Date == d.today {
				s.todayCost += c
			}
			if r.Date >= d.weekStart {
				s.weekCost += c
			}
			if r.Date >= d.monthStart {
				s.monthCost += c
			}
		}
	}
	s.weekSessions = len(sessions)
	return s
}

// --- usage API ---

var usageURL = "https://api.anthropic.com/api/oauth/usage"

type usage struct {
	sub, tier, fiveUtil, fiveReset, sevenUtil, sevenReset, extra, auth string
}

type apiResp struct {
	FiveHour *struct {
		Utilization jsontext.Value `json:"utilization"`
		ResetsAt    *string        `json:"resets_at"`
	} `json:"five_hour"`
	SevenDay *struct {
		Utilization jsontext.Value `json:"utilization"`
		ResetsAt    *string        `json:"resets_at"`
	} `json:"seven_day"`
	ExtraUsage *struct {
		IsEnabled *bool `json:"is_enabled"`
	} `json:"extra_usage"`
}

type usageCache struct {
	CachedAt int64          `json:"cached_at"`
	Identity string         `json:"identity"`
	Data     jsontext.Value `json:"data,omitzero"`
	RetryAt  int64          `json:"retry_at,omitempty"`
	Backoff  int64          `json:"backoff,omitempty"` // seconds
}

// nextBackoff doubles the previous wait, or takes the server's Retry-After seconds, clamped to [min, max].
func nextBackoff(prev time.Duration, retryAfter string) time.Duration {
	d := 2 * prev
	if s, err := strconv.Atoi(retryAfter); err == nil {
		d = time.Duration(s) * time.Second
	}
	return min(max(d, usageBackoffMin), usageBackoffMax)
}

func claudeVersion() string {
	out, err := exec.Command("claude", "--version").Output()
	if err == nil {
		if m := regexp.MustCompile(`[\d.]+`).Find(out); m != nil {
			return string(m)
		}
	}
	return "2.0.0"
}

func fmtNum(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

// rawNum keeps the API's number literal (jq prints 59.0 as 59.0), null/absent -> 0.
func rawNum(v jsontext.Value) string {
	if v.Kind() == '0' {
		return string(v)
	}
	return "0"
}

func fetchUsage(credsFile, cacheFile string) usage {
	u := usage{sub: "unknown", tier: "unknown", fiveUtil: "0", sevenUtil: "0", extra: "false", auth: "missing"}
	b, err := os.ReadFile(credsFile)
	if err != nil {
		return u
	}
	var creds struct {
		OAuth struct {
			Sub       *string  `json:"subscriptionType"`
			Tier      *string  `json:"rateLimitTier"`
			Token     string   `json:"accessToken"`
			ExpiresAt *float64 `json:"expiresAt"`
		} `json:"claudeAiOauth"`
	}
	_ = json.Unmarshal(b, &creds, jsonOpts)
	u.sub = strOr(creds.OAuth.Sub, "unknown")
	u.tier = strOr(creds.OAuth.Tier, "unknown")

	var cached usageCache
	cacheMatches, useCache := false, false
	if cb, err := os.ReadFile(cacheFile); err == nil && json.Unmarshal(cb, &cached, jsonOpts) == nil {
		cacheMatches = cached.Identity == credsFile
		useCache = cacheMatches && time.Since(time.Unix(cached.CachedAt, 0)) < usageCacheTTL
	}
	if !cacheMatches {
		cached = usageCache{Identity: credsFile}
	}

	var data []byte
	switch {
	case useCache:
		data, u.auth = cached.Data, "ok"
	case cacheMatches && time.Now().Unix() < cached.RetryAt:
		data, u.auth = cached.Data, "rate_limited"
	case creds.OAuth.Token != "":
		code, retryAfter := 0, ""
		req, _ := http.NewRequest("GET", usageURL, nil)
		req.Header.Set("Authorization", "Bearer "+creds.OAuth.Token)
		req.Header.Set("Accept", "application/json")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "claude-code/"+claudeVersion())
		req.Header.Set("anthropic-beta", "oauth-2025-04-20")
		var body []byte
		if resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req); err == nil {
			code = resp.StatusCode
			retryAfter = resp.Header.Get("Retry-After")
			body, _ = io.ReadAll(resp.Body)
			resp.Body.Close()
		}
		var probe apiResp
		if code == http.StatusOK && json.Unmarshal(body, &probe, jsonOpts) == nil {
			data, u.auth = body, "ok"
			if cb, err := json.Marshal(usageCache{CachedAt: time.Now().Unix(), Identity: credsFile, Data: jsontext.Value(body)}); err == nil {
				writeAtomic(cacheFile, cb)
			}
		} else {
			switch {
			case code == 429:
				u.auth = "rate_limited"
				b := nextBackoff(time.Duration(cached.Backoff)*time.Second, retryAfter)
				next := cached
				next.Backoff, next.RetryAt = int64(b/time.Second), time.Now().Add(b).Unix()
				if cb, err := json.Marshal(next); err == nil {
					writeAtomic(cacheFile, cb)
				}
			case code == 401 || code == 403:
				u.auth = "expired"
			case creds.OAuth.ExpiresAt != nil && *creds.OAuth.ExpiresAt > 0 && int64(*creds.OAuth.ExpiresAt) < time.Now().Unix()*1000:
				u.auth = "expired"
			default:
				u.auth = "stale"
			}
			if cacheMatches {
				data = cached.Data
			}
		}
	}

	var a apiResp
	if json.Unmarshal(data, &a, jsonOpts) == nil {
		// Plans without a 5h limit get five_hour: null; an empty FIVE_HOUR_UTIL tells the widget to hide it.
		if a.FiveHour != nil {
			u.fiveUtil = rawNum(a.FiveHour.Utilization)
			u.fiveReset = strOr(a.FiveHour.ResetsAt, "")
		} else {
			u.fiveUtil = ""
		}
		if a.SevenDay != nil {
			u.sevenUtil = rawNum(a.SevenDay.Utilization)
			u.sevenReset = strOr(a.SevenDay.ResetsAt, "")
		}
		if a.ExtraUsage != nil && a.ExtraUsage.IsEnabled != nil {
			u.extra = strconv.FormatBool(*a.ExtraUsage.IsEnabled)
		}
	}
	return u
}

// --- profiles ---

type profile struct{ name, projects, creds string }

func discoverProfiles(args []string) []profile {
	var ps []profile
	add := func(name, dir string) {
		name = strings.NewReplacer(",", "", "|", "", ":", "").Replace(name)
		if name == "" || dir == "" {
			return
		}
		if dir == "~" {
			dir = home
		} else if strings.HasPrefix(dir, "~/") {
			dir = filepath.Join(home, dir[2:])
		}
		dir = strings.TrimSuffix(dir, "/")
		proj := dir + "/projects"
		st, err := os.Stat(proj)
		if err != nil || !st.IsDir() {
			return
		}
		for _, p := range ps {
			if p.name == name {
				return
			}
			if ost, err := os.Stat(p.projects); err == nil && os.SameFile(st, ost) {
				return
			}
		}
		ps = append(ps, profile{name, proj, dir + "/.credentials.json"})
	}

	add("default", claudeDir)
	if ents, err := os.ReadDir(filepath.Join(home, ".ccs/instances")); err == nil {
		for _, e := range ents {
			if p := filepath.Join(home, ".ccs/instances", e.Name()); isDir(p) {
				add(e.Name(), p)
			}
		}
	}
	if envs, _ := filepath.Glob(filepath.Join(home, ".ccp/profiles/*.env")); len(envs) > 0 {
		for _, env := range envs {
			b, err := os.ReadFile(env)
			if err != nil {
				continue
			}
			for l := range strings.Lines(string(b)) {
				if v, ok := strings.CutPrefix(strings.TrimRight(l, "\n"), "CLAUDE_CONFIG_DIR="); ok {
					add(strings.TrimSuffix(filepath.Base(env), ".env"), v)
					break
				}
			}
		}
	}
	for _, a := range args {
		if k, v, ok := strings.Cut(a, "="); ok {
			add(k, v)
		}
	}
	return ps
}

func isDir(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

// --- output ---

func joinInts(a []int64) string {
	s := make([]string, len(a))
	for i, v := range a {
		s[i] = strconv.FormatInt(v, 10)
	}
	return strings.Join(s, ",")
}

func joinCosts(a []float64) string {
	s := make([]string, len(a))
	for i, v := range a {
		s[i] = fmt.Sprintf("%.2f", v)
	}
	return strings.Join(s, ",")
}

func modelsStr(m map[string]int64) string {
	var parts []string
	for k, v := range m {
		if v > 0 {
			parts = append(parts, k+"="+strconv.FormatInt(v, 10))
		}
	}
	sort.Strings(parts)
	return strings.Join(parts, ",")
}

// round2 matches the bash pipeline, which summed per-profile costs after formatting them to 2 decimals.
func costsStr(m map[string]float64) string {
	var parts []string
	for k, v := range m {
		parts = append(parts, fmt.Sprintf("%s=%.2f", k, v))
	}
	sort.Strings(parts)
	return strings.Join(parts, ",")
}

func round2(f float64) float64 {
	v, _ := strconv.ParseFloat(fmt.Sprintf("%.2f", f), 64)
	return v
}

func main() {
	d := calendar(time.Now())
	pr := loadPricing(d.today)
	ps := discoverProfiles(os.Args[1:])

	type result struct {
		s stats
		u usage
	}
	results := make([]result, len(ps))
	var wg sync.WaitGroup
	for i, p := range ps {
		wg.Go(func() {
			cache := filepath.Join(claudeDir, "usage-cache.json")
			if p.name != "default" {
				cache = filepath.Join(claudeDir, "usage-cache-"+p.name+".json")
			}
			var uwg sync.WaitGroup
			uwg.Go(func() { results[i].u = fetchUsage(p.creds, cache) })
			results[i].s = aggregate(dedupe(collectRecords(p.projects)), d, pr)
			uwg.Wait()
		})
	}
	wg.Wait()

	top := usage{sub: "unknown", tier: "unknown", fiveUtil: "0", sevenUtil: "0", extra: "false", auth: "missing"}
	var agg stats
	agg.weekModels = map[string]int64{}
	for i := range agg.periods {
		agg.periods[i].modelCost = map[string]float64{}
		agg.periods[i].projectCost = map[string]float64{}
	}
	var daily [7]int64
	var dailyCost [7]float64
	type list struct {
		key, sep string
		vals     []string
	}
	var lists []*list
	byKey := map[string]*list{}
	add := func(k, sep, v string) {
		l := byKey[k]
		if l == nil {
			l = &list{key: k, sep: sep}
			byKey[k] = l
			lists = append(lists, l)
		}
		l.vals = append(l.vals, v)
	}

	for i, p := range ps {
		s, u := results[i].s, results[i].u
		if p.name == "default" {
			top = u
		}
		agg.weekTokens += s.weekTokens
		agg.weekMsgs += s.weekMsgs
		agg.monthTokens += s.monthTokens
		agg.weekSessions += s.weekSessions
		for j := range 7 {
			daily[j] += s.daily[j]
			dailyCost[j] += round2(s.dailyCost[j])
		}
		agg.todayCost += round2(s.todayCost)
		agg.weekCost += round2(s.weekCost)
		agg.monthCost += round2(s.monthCost)
		for m, v := range s.weekModels {
			agg.weekModels[m] += v
		}
		for pi := range agg.periods {
			agg.periods[pi].merge(&s.periods[pi])
		}
		n := p.name + ":"
		add("PROFILE_SUBSCRIPTION", ",", n+u.sub)
		add("PROFILE_TIER", ",", n+u.tier)
		add("PROFILE_WEEK_TOKENS", ",", n+strconv.FormatInt(s.weekTokens, 10))
		add("PROFILE_MONTH_TOKENS", ",", n+strconv.FormatInt(s.monthTokens, 10))
		add("PROFILE_WEEK_MESSAGES", ",", n+strconv.FormatInt(s.weekMsgs, 10))
		add("PROFILE_WEEK_SESSIONS", ",", n+strconv.Itoa(s.weekSessions))
		add("PROFILE_TODAY_COST", ",", n+fmt.Sprintf("%.2f", s.todayCost))
		add("PROFILE_WEEK_COST", ",", n+fmt.Sprintf("%.2f", s.weekCost))
		add("PROFILE_MONTH_COST", ",", n+fmt.Sprintf("%.2f", s.monthCost))
		add("PROFILE_DAILY", "|", n+joinInts(s.daily[:]))
		add("PROFILE_DAILY_COSTS", "|", n+joinCosts(s.dailyCost[:]))
		add("PROFILE_WEEK_MODELS", "|", n+modelsStr(s.weekModels))
		add("PROFILE_FIVE_HOUR_UTIL", ",", n+u.fiveUtil)
		add("PROFILE_SEVEN_DAY_UTIL", ",", n+u.sevenUtil)
		add("PROFILE_FIVE_HOUR_RESET", ",", n+u.fiveReset)
		add("PROFILE_SEVEN_DAY_RESET", ",", n+u.sevenReset)
		add("PROFILE_EXTRA_USAGE", ",", n+u.extra)
		add("PROFILE_AUTH_STATE", ",", n+u.auth)
	}

	allSessions, allMessages, firstSession := "0", "0", "unknown"
	if b, err := os.ReadFile(filepath.Join(claudeDir, "stats-cache.json")); err == nil {
		var sc struct {
			Sessions *float64 `json:"totalSessions"`
			Messages *float64 `json:"totalMessages"`
			First    *string  `json:"firstSessionDate"`
		}
		if json.Unmarshal(b, &sc, jsonOpts) == nil {
			if sc.Sessions != nil {
				allSessions = fmtNum(*sc.Sessions)
			}
			if sc.Messages != nil {
				allMessages = fmtNum(*sc.Messages)
			}
			firstSession, _, _ = strings.Cut(strOr(sc.First, "unknown"), "T")
		}
	}

	rate := "0"
	if pr != nil && pr.USDEURRate > 0 {
		rate = fmtNum(pr.USDEURRate)
	}
	names := make([]string, len(ps))
	for i, p := range ps {
		names[i] = p.name
	}

	w := bufio.NewWriter(os.Stdout)
	defer w.Flush()
	kv := func(k, v string) { fmt.Fprintf(w, "%s=%s\n", k, v) }
	kv("SUBSCRIPTION_TYPE", top.sub)
	kv("RATE_LIMIT_TIER", top.tier)
	kv("FIVE_HOUR_UTIL", top.fiveUtil)
	kv("FIVE_HOUR_RESET", top.fiveReset)
	kv("SEVEN_DAY_UTIL", top.sevenUtil)
	kv("SEVEN_DAY_RESET", top.sevenReset)
	kv("EXTRA_USAGE_ENABLED", top.extra)
	kv("AUTH_STATE", top.auth)
	kv("WEEK_MESSAGES", strconv.FormatInt(agg.weekMsgs, 10))
	kv("WEEK_SESSIONS", strconv.Itoa(agg.weekSessions))
	kv("WEEK_TOKENS", strconv.FormatInt(agg.weekTokens, 10))
	kv("WEEK_MODELS", modelsStr(agg.weekModels))
	kv("ALLTIME_SESSIONS", allSessions)
	kv("ALLTIME_MESSAGES", allMessages)
	kv("FIRST_SESSION", firstSession)
	kv("DAILY", joinInts(daily[:]))
	kv("MONTH_TOKENS", strconv.FormatInt(agg.monthTokens, 10))
	kv("TODAY_COST", fmt.Sprintf("%.2f", agg.todayCost))
	kv("WEEK_COST", fmt.Sprintf("%.2f", agg.weekCost))
	kv("MONTH_COST", fmt.Sprintf("%.2f", agg.monthCost))
	kv("DAILY_COSTS", joinCosts(dailyCost[:]))
	kv("USD_EUR_RATE", rate)
	kv("PROFILES", strings.Join(names, ","))
	for _, l := range lists {
		kv(l.key, strings.Join(l.vals, l.sep))
	}
	// Breakdowns are input,output,cache_read,cache_write; model costs are family=usd.
	for pi, name := range []string{"TODAY", "WEEK", "MONTH"} {
		b := &agg.periods[pi]
		kv("TOKENS_"+name, joinInts(b.tok[:]))
		kv("COSTS_"+name, joinCosts(b.cost[:]))
		kv("MODEL_COSTS_"+name, costsStr(b.modelCost))
		kv("PROJECT_COSTS_"+name, costsStr(b.projectCost))
	}
}
