# SoundCloud Batch Downloader

A Firefox sidebar extension that scans a SoundCloud playlist and reports available download options.

## Supported sources

- **SoundCloud** - download tracks when the uploader has enabled downloads.
- **Hypeddit** - can automatically fill email forms and complete Spotify & Instagram gates.
- **Bandcamp** - can automatically find and download tracks whenever possible (both direct and email downloads).
- **Gaterush** - can fill name, email and comment fields, authorize SoundCloud, and skip Instagram.
- **Droploud** - can work through supported email, Instagram, SoundCloud, and Droploud follow gate steps.
- **Dropbox** - can automatically download via links to single tracks, but not to folders (yet).
- **Pumpyoursound** - detect links to this service in the report.

Support depends on the page's gate and may not cover every variation. Third-party websites can change their layouts or requirements.

## Install and use

1. Open Firefox and visit `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on** and select this repository's `manifest.json`.
3. Open a SoundCloud playlist in Firefox.
4. Click the extension's toolbar button to open the sidebar, then choose **Scan playlist**. The scan can continue while another tab or window is active; scrolling through the playlist first is not required.

- **Title** opens the SoundCloud track page.
- **Link** opens a discovered source page.
- **Download** starts the download and displays its progress.

## Settings and report

Open **Settings** in the sidebar and save the name and email you want used for supported gate forms. Submitting an email gate shares that address with the gate provider and artist. If either setting is blank, the extension uses the corresponding `DEFAULT_GATE_NAME`, `DEFAULT_GATE_EMAIL`, and `DEFAULT_GATE_COMMENT` values in `settings.js`.

## TODO

- Add support for more gates
	- linksr.io (https://soundcloud.com/jaxonwild/choparezz)
    - valorizd.app (https://soundcloud.com/ader2k/overseas-x-jeans-ader2k)
    - ffm.to (https://soundcloud.com/nightmoderecs/cani)
    - lnk.to (https://soundcloud.com/elmyxmusic/revesaparremix)
    - Google Drive (https://soundcloud.com/xxena_00/elysian-hardcore)
- Fix region locked tracks appearing only as unavailable and not region locked
- Add batch downloads and start/end playlist markers
- Fix on "Finished" pill hover, stuck at loading cursor
- Fix latest playlist scan not being saved on extension close
- Add manual "Downloaded" tickbox to mark existing tracks on disk
- Add import/export playlist scan with download status
- Add hierarchy for tracks with multiple links (Soundcloud direct > Hypeddit > Bandcamp > everything else)
- Fix various bugs that occur when re-running the extension on other playlists
## Gate automation architecture

Gate requests share a FIFO queue, automation deadline, popup timer, and tab and download registries in `gate-run-lifecycle.js`. The queue is released when a browser download starts, when an adapter reaches another supported completion point, or when the run fails. Downloads continue to be tracked after the next gate begins.

`gate-download-manager.js` routes browser events to the service adapters. Hypeddit/Dropbox and Droploud/Gaterush keep their own URL rules, popup matching, completion criteria, and cleanup behavior in their respective manager files. Page runners implement the gate controls; Droploud and Gaterush share the input and wait helpers in `gate-page-actions.js`. A new service should use the shared lifecycle through an adapter, define its own page and popup behavior, and specify when its run is complete.
