# Run II Content Engine on a Chromebook

This setup runs the project's Linux, Node.js, Python, FFmpeg, Chromium, and Playwright dependencies inside GitHub Codespaces. Nothing needs to be installed on the Chromebook itself.

## Create the cloud development environment

1. Open this repository on GitHub.
2. Select the branch `setup/codespaces-chromebook`.
3. Click **Code** → **Codespaces** → **Create codespace on setup/codespaces-chromebook**.
4. Wait for the first container build to finish. The build uses the existing `Dockerfile.generate`.
5. Use the integrated terminal in the browser.

## Start the browser dashboard

1. Add a GitHub Codespaces secret named `OPENAI_API_KEY` and grant access to `henriquefelix8920/ii-content-engine`. See [GitHub's Codespaces secrets guide](https://docs.github.com/en/codespaces/managing-your-codespaces/managing-your-account-specific-secrets-for-github-codespaces).
2. Create or restart the Codespace after adding the secret so it is injected into the environment.
3. In the browser-based terminal, run:

```bash
npm start
```

4. In the **Ports** tab, open port **3000**. Keep the port visibility set to **Private**.

The dashboard creates carousel scripts with the OpenAI Responses API, creates each slide with the OpenAI Images API, adds the text overlays, and presents a preview and downloadable slides. API generation uses your OpenAI API billing/credits.

## Verify the environment

Run:

```bash
node --version
npm --version
python3 --version
ffmpeg -version
node code/cli/video.js --list-templates
```

The repository's dependencies are installed in the Codespace. The Chromebook only needs a modern browser and internet access.

## Important notes

- Keep API keys in Codespaces secrets or environment variables. Never commit a real key to `.env`, source files, or Git.
- The carousel renderer now supports OpenAI Images API for slide images and reference-image edits. Set `OPENAI_API_KEY` as a Codespaces secret and choose `IMAGE_PROVIDER=openai` or pass `--image-model openai`. Existing generated video clips still use the xAI/Grok provider.
- The current Docker image is a generation environment, not a browser-based content dashboard. This Codespaces setup establishes a remote terminal first. A web interface can be added as a later step.
- Media files and generated artifacts are stored in the Codespace workspace under `output/`. Download important results or push suitable non-secret artifacts to durable storage before deleting the Codespace.
- Codespaces usage is subject to the account's included quota and billing settings.

## Start here

After the environment has finished building, run:

```bash
node code/cli/video.js --list-templates
```

Then use the CLI help or the project's workflow documentation to prepare a generation run. Do not start an actual image/video generation until the intended provider API key is configured.
