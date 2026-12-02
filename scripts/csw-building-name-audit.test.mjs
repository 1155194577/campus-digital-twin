import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("the CSW name audit escapes spreadsheet formula prefixes in every field", () => {
  const cells = JSON.parse(execFileSync("python3", ["-B", "-c", `
import csv
import io
import json
from prepare_csw_building_names import write_name_audit

output = io.StringIO(newline="")
write_name_audit(output, [["=1+1", "+name", "-name", "@name", "\\tname", "\\rname", "plain, name"]])
output.seek(0)
print(json.dumps(list(csv.reader(output))[1]))
`], { cwd: new URL(".", import.meta.url), encoding: "utf8" }));
  assert.deepEqual(cells, ["'=1+1", "'+name", "'-name", "'@name", "'\tname", "'\rname", "plain, name"]);
});
