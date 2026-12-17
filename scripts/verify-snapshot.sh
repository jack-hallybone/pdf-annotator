#!/bin/sh
# Runs verify on a snapshot of the tree, not on the tree itself. The build and preview services work in the same folder: started while verify was running, preview's own `npm ci` and build swapped node_modules and dist out from under it, and verify failed partway through with missing Playwright modules and a build that could not finish. The snapshot is taken once, at the start, so verify also checks exactly the source it began with.
set -u

mkdir -p /work
tar -C /app \
  --exclude=./node_modules \
  --exclude=./dist \
  --exclude=./.generated \
  --exclude=./test-results \
  -cf - . | tar -C /work -xf -
cd /work || exit 1

npm ci && xvfb-run --auto-servernum npm run verify:run
status=$?

# deploy.yml publishes the dist/ that verify leaves behind, and test-results/ is where a failure's screenshots and traces are.
for output in dist test-results; do
  rm -rf "/app/$output"
  if [ -d "$output" ]; then
    cp -R "$output" "/app/$output"
  fi
done

exit "$status"
