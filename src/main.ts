import type { DetectionSurfaceInfo, OpenSurfaceResult, SurfaceContext, SurfacePlugin } from '@companion-surface/base'
import { Input, Output } from '@julusian/midi/lazy'
import { GridSurface } from './instance.js'
import { buildLayout, type GridModule } from './layout.js'
import { inputNames, isGridPort, outputNames, pairedOutput } from './midi-ports.js'
import { CMD_HELLO, parseSysex, whoMessage } from './protocol.js'

/** How long to listen for modules announcing themselves when opening */
const DISCOVERY_MS = 1500

export interface GridPortInfo {
	inputName: string
	outputName: string
}

function closeQuietly(...ports: Array<Input | Output>): void {
	for (const port of ports) {
		try {
			port.closePort()
			port.destroy()
		} catch {
			/* empty */
		}
	}
}

/** Ask every module on the Grid to say what it is and where it sits */
async function discoverModules(input: Input, output: Output): Promise<GridModule[]> {
	const found = new Map<string, GridModule>()
	const onSysex = (bytes: Buffer) => {
		const msg = parseSysex(bytes)
		if (msg?.cmd === CMD_HELLO) {
			found.set(`${msg.x},${msg.y}`, { x: msg.x, y: msg.y, hwcfg: msg.hwcfg, elementCount: msg.elementCount })
		}
	}
	input.on('sysex', onSysex)
	try {
		output.sendMessage(whoMessage())
		await new Promise((r) => setTimeout(r, DISCOVERY_MS / 2))
		output.sendMessage(whoMessage()) // a second ask, in case the first was missed
		await new Promise((r) => setTimeout(r, DISCOVERY_MS / 2))
	} finally {
		input.off('sysex', onSysex)
	}
	return [...found.values()]
}

const GridPlugin: SurfacePlugin<GridPortInfo> = {
	init: async (): Promise<void> => {},
	destroy: async (): Promise<void> => {},

	scanForSurfaces: async (): Promise<DetectionSurfaceInfo<GridPortInfo>[]> => {
		const inputs = inputNames()
		const outputs = outputNames()
		const found: DetectionSurfaceInfo<GridPortInfo>[] = []
		for (const inputName of inputs.filter(isGridPort)) {
			const outputName = pairedOutput(inputName, inputs, outputs)
			if (!outputName) continue
			found.push({
				deviceHandle: `grid:${inputName}`,
				surfaceId: `intech-grid:${inputName}`,
				description: `Intech Grid (${inputName})`,
				pluginInfo: { inputName, outputName },
			})
		}
		return found
	},

	openSurface: async (surfaceId: string, info: GridPortInfo, context: SurfaceContext): Promise<OpenSurfaceResult> => {
		const input = new Input()
		const output = new Output()
		try {
			const inIndex = inputNames().indexOf(info.inputName)
			const outIndex = outputNames().indexOf(info.outputName)
			if (inIndex < 0 || outIndex < 0) throw new Error("Can't find the Grid's MIDI port. Is it still plugged in?")
			input.ignoreTypes(false, true, true) // let SysEx through
			input.openPort(inIndex)
			output.openPort(outIndex)

			const modules = await discoverModules(input, output)
			if (modules.length === 0) {
				throw new Error(
					"No Grid modules answered. Has each module got the Companion setup script (it's in the module help)? " +
						'Also close Grid Editor or anything else using the Grid MIDI port, then try again.',
				)
			}
			const layout = buildLayout(modules)

			return {
				surface: new GridSurface(surfaceId, context, input, output, info.inputName, info.outputName, layout),
				registerProps: {
					brightness: true,
					surfaceLayout: layout.surfaceLayout,
					transferVariables: layout.variables,
					pincodeMap: null,
					location: info.inputName,
					configFields: [
						{
							id: 'faderStep',
							type: 'number',
							label: 'Fader/pot movement per rotate step',
							description:
								'As faders and pots move, they fire rotate left/right on their button, once per this many steps of 0-127 over full travel. ' +
								'1 = every step (what the SQ Rebel fader presets need, so the level follows the fader smoothly). ' +
								'Higher = fewer, coarser steps, handy if things feel a bit twitchy. 1 to 32, default 1.',
							default: 1,
							min: 1,
							max: 32,
						},
						{
							id: 'valueIntervalMs',
							type: 'number',
							label: 'Fader value update interval (ms)',
							description:
								"How often each fader/pot's value variable updates, at most, in ms. Don't worry, the final position always gets sent. " +
								'0 = every change: use 0 when the fader\'s button actions read the value as they rotate (the SQ Rebel fader presets do), so the value is always there first. ' +
								"For a variable-changed trigger instead, anything above 50 keeps Companion's 'Rate limited' warning quiet (it runs a trigger at most every 50 ms). 0 to 1000, default 60.",
							default: 60,
							min: 0,
							max: 1000,
						},
						{
							id: 'crew',
							type: 'static-text',
							label: "Psst. This one's got mates. 🍹",
							value:
								"Intech Grid is part of a little crew of Companion modules: some brand new, some old favourites given a good tweak. Want to know who else is in the crew, or grab the freshest version of each one? It's all here: " +
								'https://github.com/nisted/companion-modules',
						},
					],
				},
			}
		} catch (e) {
			closeQuietly(input, output)
			throw e
		}
	},
}

export default GridPlugin
