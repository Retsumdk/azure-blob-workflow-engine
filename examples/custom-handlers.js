import { registry, run } from "azure-blob-workflow-engine";

registry.register("word-count", async (input, ctx) => {
  const blob = await ctx.store.get(input.key);
  const text = new TextDecoder().decode(blob.data);
  return { words: text.split(/\s+/).filter(Boolean).length };
});

await run(["run", "--workflow", "examples/local-pipeline.json", "--store", "file:///tmp/abwe-demo"]);
