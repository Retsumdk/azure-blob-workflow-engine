# Examples

## local-pipeline.json
A two-task workflow: write a raw file to the blob store, then write a processed
summary derived from it. Run it with the built-in handlers:

```bash
bun run src/cli.ts run --workflow examples/local-pipeline.json --store file:///tmp/abwe-demo
cat /tmp/abwe-demo/processed/summary.txt
```

## custom-handlers.js
Register your own task handlers, then run a workflow file that references them
by handler id. Copy this file, edit the handler bodies, and keep the JSON
workflow as the declarative shape of your pipeline.
