// Package web holds the page templates and static files, built into the
// binary so the image needs nothing next to it.
package web

import "embed"

//go:embed templates static
var FS embed.FS
