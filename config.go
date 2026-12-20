package main

import (
	"fmt"
	"math"

	pluginv1 "github.com/Silo-Server/silo-plugin-sdk/pkg/pluginproto/silo/plugin/v1"
)

// configKey is the global config schema whose fields Config holds.
const configKey = "appearance"

// Config is what the browser script receives. Field names are the script's.
type Config struct {
	Enabled        bool    `json:"enabled"`
	Edges          string  `json:"edges"`
	Brightness     float64 `json:"brightness"`
	Saturation     float64 `json:"saturation"`
	UpdateInterval float64 `json:"updateInterval"`
	FadeSeconds    float64 `json:"fadeSeconds"`
	DetectBars     bool    `json:"detectBars"`
	FullscreenOnly bool    `json:"fullscreenOnly"`
}

// DefaultConfig matches the default_value of every field in manifest.json.
func DefaultConfig() Config {
	return Config{
		Enabled:        true,
		Edges:          "sides",
		Brightness:     90,
		Saturation:     130,
		UpdateInterval: 3,
		FadeSeconds:    2,
		DetectBars:     true,
		FullscreenOnly: false,
	}
}

// ParseConfig reads the appearance entry. Missing fields keep their defaults,
// and numbers outside the form's limits are clamped, so a fresh install or a
// partly saved form still yields a usable script. Only a field of the wrong
// type is an error.
func ParseConfig(entries []*pluginv1.ConfigEntry) (Config, error) {
	cfg := DefaultConfig()
	var values map[string]any
	for _, entry := range entries {
		if entry != nil && entry.GetKey() == configKey && entry.GetValue() != nil {
			values = entry.GetValue().AsMap()
		}
	}
	if values == nil {
		return cfg, nil
	}

	var err error
	readBool := func(key string, target *bool) {
		if err != nil {
			return
		}
		raw, ok := values[key]
		if !ok || raw == nil {
			return
		}
		value, isBool := raw.(bool)
		if !isBool {
			err = fmt.Errorf("%s.%s must be a boolean", configKey, key)
			return
		}
		*target = value
	}
	readNumber := func(key string, low, high float64, target *float64) {
		if err != nil {
			return
		}
		raw, ok := values[key]
		if !ok || raw == nil {
			return
		}
		value, isNumber := raw.(float64)
		if !isNumber || math.IsNaN(value) || math.IsInf(value, 0) {
			err = fmt.Errorf("%s.%s must be a number", configKey, key)
			return
		}
		*target = math.Min(high, math.Max(low, value))
	}

	readBool("enabled", &cfg.Enabled)
	readBool("detect_bars", &cfg.DetectBars)
	readBool("fullscreen_only", &cfg.FullscreenOnly)
	readNumber("brightness", 10, 150, &cfg.Brightness)
	readNumber("saturation", 50, 250, &cfg.Saturation)
	readNumber("update_interval", 0.5, 60, &cfg.UpdateInterval)
	readNumber("fade_seconds", 0, 30, &cfg.FadeSeconds)
	// "blur" and "updates_per_second" belonged to versions before 0.2.0;
	// saved values for them are accepted and ignored.
	if err != nil {
		return DefaultConfig(), err
	}
	if raw, ok := values["edges"]; ok && raw != nil {
		edges, isString := raw.(string)
		switch {
		case !isString:
			return DefaultConfig(), fmt.Errorf("%s.edges must be a string", configKey)
		case edges == "sides" || edges == "all":
			cfg.Edges = edges
		}
		// An unknown choice keeps the default rather than failing Configure.
	}
	return cfg, nil
}
