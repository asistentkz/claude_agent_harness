// Package migrations embeds the SQL files. They are applied by
// `server migrate up` as a separate deploy step, never at server start: two
// instances starting together would apply them twice at once.
//
// Never edit a migration that has been applied anywhere: databases on
// different machines would end up different. Add a new file named by time,
// <yyyymmddhhmmss>_<name>.sql, with both Up and Down.
package migrations

import "embed"

//go:embed *.sql
var FS embed.FS
