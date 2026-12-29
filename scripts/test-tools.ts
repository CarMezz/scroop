/* Run with: npx tsx scripts/test-tools.ts  — text map format, logic graph, VPK/VTF/asset tools. No Electron, no Three, no Yjs. */
import { looksLikeTextMap, parseTextMap, serializeTextMap } from '../src/shared/textmap';
import { checkScene, estimateMapBudget } from '../src/shared/check';
import {
  appendRow,
  buildGraph,
  editRow,
  layoutGraph,
  renameTargetInText,
  splitLines,
  traceCascade,
  uniqueName
} from '../src/shared/logicgraph';
import { PREFABS } from '../src/shared/prefabs';
import { normalizeScene } from '../src/shared/scene';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssetStore, resolveSearchPaths } from '../src/main/assets';
import { VpkArchive } from '../src/main/vpk';
import { parseKv, parseVmt } from '../src/shared/kv';
import { Brush, ENTITY_DEFS, Entity, fromSource, MATERIALS, SHAPES, V3 } from '../src/shared/types';
import { aabbIntersectsConvex, convexSurfaceY, uniqueVertices } from '../src/shared/collision';
import { parseCompileLog } from '../src/shared/compilelog';
import { sampleDispAlpha, subdivideDisplacement, worldSolidForBrush } from '../src/shared/geometry';
import { parseSourceModel } from '../src/shared/mdl';
import { inspectBsp, parsePrtFile, patchBspEntities, readBspEntities } from '../src/shared/bsp';
import { curvedArchParts, dropPointToSurface, generateProceduralMap, heightmapToDisplacements, radialArray, scatterPropsOnBrushes, spiralStairsParts, splineRoadDisplacements } from '../src/shared/generators';
import { generateQcFile, generateSmdReference, parseGlbMesh, parseObjMesh } from '../src/shared/modelConvert';
import { CC_PRESETS, generateCloseCaptionsTxt, generateColorCorrectionLut, generateSkillCfg, generateSoundscapesTxt, generateWeaponScript, getGameProfile, injectWavLoopCue, SKILL_PRESETS } from '../src/shared/modstudio';
import { handleMcpRpc } from '../src/main/mcp';
import { autoNodrawOccluded, build3DSkyboxShell, checkAreaportalBrush, collectSceneAssetRefs, computeInfoNodeLinks, generateInfoNodes, makeHintSkipBrush } from '../src/shared/optimize';
import { exportVmf } from '../src/shared/vmfExporter';
import { importVmf } from '../src/shared/vmfImporter';
import { decodeVtf, encodeVtfAdvanced, encodeVtfRgba, generateNormalMapRgba, imageSize } from '../src/shared/vtf';
import {
  buildDialogEntities,
  defaultModGui,
  formatSourceCoord,
  generateDialogTitlesEntries,
  generateGameMenuRes,
  generateLoadingDialogRes,
  GUI_THEME_PRESETS,
  hexToSourceRgba,
  normalizeModGui,
  parseSourceCoord,
  patchHudLayoutRes,
  patchSchemeColors
} from '../src/shared/gui';

let failed = 0;
let passed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) passed++;
  else {
    failed++;
    console.error('  FAIL:', msg);
  }
}
const near = (a: number, b: number, tol = 1e-6): boolean => Math.abs(a - b) <= tol;

/** True when a Source-space point lies inside any brush (box shapes only). */
function covers(brushes: Brush[], p: [number, number, number]): boolean {
  const t = fromSource(p as V3);
  return brushes.some((b) => b.shape === 'box' && [0, 1, 2].every((i) => t[i] > b.pos[i] - b.size[i] / 2 + 1e-6 && t[i] < b.pos[i] + b.size[i] / 2 - 1e-6));
}

// ============================================================ Text map format
console.log('Text map format + instruction file');
{
  const doc = readFileSync(join(process.cwd(), 'AI_INSTRUCTIONS.md'), 'utf8').replace(/\r\n/g, '\n'); // git на Windows может отдать CRLF
  const blocks = [...doc.slice(doc.indexOf('## Example')).matchAll(/```srcoop\n([\s\S]*?)```/g)].map((x) => x[1]);
  ok(blocks.length === 2, `instruction file carries two examples (${blocks.length})`);
  const r = parseTextMap(blocks[0]);
  ok(r.errors.length === 0, `first example parses without errors (${r.errors.join('; ')})`);
  ok(r.warnings.length === 0, `example has no warnings (${r.warnings.join('; ')})`);
  ok(r.brushes.length === 8 + 8 + 2, `example makes 18 brushes (got ${r.brushes.length})`);
  ok(r.entities.length === 3, `example makes 3 point entities (got ${r.entities.length})`);
  const btn = r.brushes.find((b) => b.ent?.classname === 'func_button');
  ok(btn?.ent?.outputs === 'OnPressed,door_a,Open,,0,-1', `button got its output (${btn?.ent?.outputs})`);
  ok(r.brushes.find((b) => b.ent?.classname === 'func_door')?.ent?.props.movedir === '-90 0 0', 'door keyvalues are kept (movedir)');
  ok(r.brushes.find((b) => b.ent?.classname === 'func_door')?.ent?.props.targetname === 'door_a', 'name= became targetname');

  // geometry: doorway is open, wall beside it and lintel above it are solid
  const walls = r.brushes.filter((b) => !b.ent);
  ok(!covers(walls, [0, 248, 50]), 'doorway in A north wall is open at (0,248,50)');
  ok(covers(walls, [100, 248, 50]), 'wall beside the doorway is solid');
  ok(covers(walls, [0, 248, 150]), 'lintel above the doorway is solid');
  ok(covers(walls, [0, 0, -8]), 'floor slab is solid (z -16..0)');
  ok(!covers(walls, [0, 0, 8]), 'room interior is empty');
  ok(!covers(walls, [0, 264, 50]), 'matching hole in room B south wall is open');

  // sealed: the editor's own leak check finds no leak for the example
  const issues = checkScene(normalizeScene({ brushes: r.brushes, entities: r.entities }));
  ok(!issues.some((i) => /leak/i.test(i.text) && i.level === 'error'), `example is sealed (${issues.filter((i) => i.level === 'error').map((i) => i.text).join('; ')})`);

  // second example: logic puzzle
  const r2x = parseTextMap(blocks[1]);
  ok(r2x.errors.length === 0 && r2x.warnings.length === 0, `logic example parses cleanly (${[...r2x.errors, ...r2x.warnings].join('; ')})`);
  ok(r2x.brushes.length === 8 + 8 + 3 && r2x.entities.length === 4, `logic example makes 19 brushes and 4 entities (${r2x.brushes.length}/${r2x.entities.length})`);
  const sc2 = normalizeScene({ brushes: r2x.brushes, entities: r2x.entities });
  ok(!checkScene(sc2).some((i) => i.level === 'error'), `logic example passes the map check (${checkScene(sc2).filter((i) => i.level === 'error').map((i) => i.text).join('; ')})`);
  const g2 = buildGraph(sc2);
  ok(g2.issues.length === 0 && g2.edges.length === 3, `logic example graph: 3 links, no issues (${g2.edges.length}, ${g2.issues.map((i) => i.text).join('; ')})`);
  ok(g2.edges.filter((e) => e.conn.input === 'Add' && e.once).length === 2, 'both buttons add to the counter once');

  // coordinate conversion
  const one = parseTextMap('brush 0 0 0 64 32 16 DEV/GRAYGRID');
  const b = one.brushes[0];
  ok(b && near(b.pos[0], 32) && near(b.pos[1], 8) && near(b.pos[2], -16), `brush centre converted to Three space (${b?.pos})`);
  ok(b && near(b.size[0], 64) && near(b.size[1], 16) && near(b.size[2], 32), `brush size converted (${b?.size})`);
  ok(b?.material === 'DEV/GRAYGRID', 'bare material token accepted');

  // robustness
  const dirty = parseTextMap('Here you go:\n```srcoop\nbrush 0 0 0 64 64 16\nfoo bar\nbrush 1 2\nent light 0 0 64\nOnTrigger,x,Open\n```\nEnjoy!');
  ok(dirty.brushes.length === 1 && dirty.entities.length === 1, 'fenced answer with chatter is parsed');
  ok(dirty.errors.length === 1 && dirty.warnings.length >= 1, 'bad lines are reported, not fatal');
  ok(looksLikeTextMap('```\nroom 0 0 0 256 256 128\n```') && !looksLikeTextMap('hello world') && !looksLikeTextMap('{"srcoop":2}'), 'looksLikeTextMap detects the format');
  ok(parseTextMap('room 0 0 0 20 20 20').errors.length === 1, 'room that is too small for its walls is an error');

  // brush entity groups share one entity
  const g = parseTextMap('bent func_door 0 0 0 32 8 64 group=d name=dd speed=200\nbent func_door 32 0 0 64 8 64 group=d\nout OnOpen,x,Kill,,0,1');
  ok(g.brushes.length === 2 && g.brushes[0].group === g.brushes[1].group, 'grouped bent lines share a group');
  ok(g.brushes[1].ent?.props.targetname === 'dd' && g.brushes.every((x) => x.ent?.outputs === 'OnOpen,x,Kill,,0,1'), 'group members share keyvalues and outputs');

  // stairs / ramp / prefab (including 90° rotation)
  const st = parseTextMap('stairs 0 0 0 128 64 64 dir=+x step=16 clip=1');
  ok(st.brushes.length === 4 + 1 && st.brushes.at(-1)?.material === 'TOOLS/TOOLSPLAYERCLIP', `stairs with clip: 4 steps + ramp (${st.brushes.length})`);
  const rp = parseTextMap('ramp 0 0 0 64 64 32 dir=-y');
  ok(rp.brushes[0].shape === 'wedge3', 'ramp dir=-y → wedge3');
  const pid = PREFABS[0].id;
  const pf = parseTextMap(`prefab ${pid} 512 0 0`);
  ok(pf.errors.length === 0 && pf.brushes.length + pf.entities.length > 0, 'prefab command inserts a built-in prefab');
  const pfr = parseTextMap('prefab door_button 0 0 0 rot=90');
  const pfrDoor = pfr.brushes.find((b) => b.ent?.classname === 'func_door');
  const pfrBtn = pfr.brushes.find((b) => b.ent?.classname === 'func_button');
  ok(pfr.errors.length === 0 && pfr.warnings.length === 0 && pfrDoor?.ent?.props.movedir === '-90 0 0' && pfrBtn?.ent?.props.movedir === '0 180 0', `prefab rot=90 rotates button movedir while keeping vertical door movedir (${pfrDoor?.ent?.props.movedir} / ${pfrBtn?.ent?.props.movedir})`);
  const pfs = parseTextMap('prefab stairs_smooth 0 0 0 rot=90');
  ok(pfs.brushes.some((b) => b.shape === 'wedge1'), 'prefab rot=90 rotates wedge shape');
  ok(parseTextMap('prefab nope 0 0 0').errors.length === 1, 'unknown prefab is an error');

  // meta, per-surface room materials, hole clamping, brush yaw/rot roundtrip
  const fancy = parseTextMap([
    'meta skyname=sky_day02_05 title="Dockside"',
    'room -256 -256 -16 256 256 192 floor=TILE/TILEFLOOR001A wall=BRICK/BRICKWALL003A ceil=METAL/METALFLOOR001A hole=n:0:64:112',
    'brush -32 -32 0 32 32 64 CONCRETE/CONCRETEWALL001A yaw=35',
    'brush 64 0 0 96 32 64 METAL/METALWALL001A rot="15 25 -10"',
    'bent func_breakable 128 0 0 192 8 64 mat=GLASS/GLASSWINDOW001A yaw=45 health=25'
  ].join('\n'));
  ok(fancy.errors.length === 0, `fancy commands parse without errors (${fancy.errors.join('; ')})`);
  ok(fancy.meta?.skyname === 'sky_day02_05' && fancy.meta?.title === 'Dockside', 'meta skyname and title parsed');
  ok(fancy.brushes.some((b) => b.material === 'TILE/TILEFLOOR001A') && fancy.brushes.some((b) => b.material === 'BRICK/BRICKWALL003A') && fancy.brushes.some((b) => b.material === 'METAL/METALFLOOR001A'), 'room floor=/wall=/ceil= override surfaces');
  const roomSlabs = fancy.brushes.slice(0, -3);
  ok(roomSlabs.every((b) => b.pos[0] - b.size[0] / 2 >= -256 - 1e-4 && b.pos[0] + b.size[0] / 2 <= 256 + 1e-4), 'room hole at offset=0 stays clamped inside room box');
  const yawBrush = fancy.brushes.find((b) => b.rot && b.rot[1] === 35);
  const rotBrush = fancy.brushes.find((b) => b.rot && b.rot[0] === 15);
  const glassEnt = fancy.brushes.find((b) => b.ent?.classname === 'func_breakable');
  ok(!!yawBrush && !!rotBrush && glassEnt?.material === 'GLASS/GLASSWINDOW001A' && glassEnt.rot?.[1] === 45, 'yaw=/rot= and bent mat= parsed');
  const fancySer = serializeTextMap(fancy.brushes, fancy.entities, fancy.meta);
  const fancyBack = parseTextMap(fancySer);
  ok(fancyBack.errors.length === 0 && fancyBack.meta?.skyname === 'sky_day02_05' && fancyBack.meta?.title === 'Dockside', 'meta survives SrcText roundtrip');
  ok(fancyBack.brushes.some((b) => b.rot?.[1] === 35) && fancyBack.brushes.some((b) => b.rot?.[0] === 15 && b.rot?.[2] === -10), 'brush yaw/rot survive SrcText roundtrip');

  // roundtrip through the serializer
  const text = serializeTextMap(r.brushes, r.entities);
  const r2 = parseTextMap(text);
  ok(r2.errors.length === 0, `serialized text parses (${r2.errors.join('; ')})`);
  ok(r2.brushes.length === r.brushes.length && r2.entities.length === r.entities.length, `roundtrip keeps counts (${r2.brushes.length}/${r2.entities.length})`);
  const sameGeom = r.brushes.every((a) => r2.brushes.some((c) => [0, 1, 2].every((i) => near(a.pos[i], c.pos[i], 0.01) && near(a.size[i], c.size[i], 0.01))));
  ok(sameGeom, 'roundtrip keeps every brush position and size');
  const btn2 = r2.brushes.find((x) => x.ent?.classname === 'func_button');
  ok(btn2?.ent?.outputs === 'OnPressed,door_a,Open,,0,-1', 'roundtrip keeps outputs');

  // arch & terrain commands
  const ar = parseTextMap('arch -128 -8 0 128 8 160 pillar=32 bevel=32 BRICK/BRICKWALL003A');
  ok(ar.errors.length === 0 && ar.brushes.length === 5 && ar.brushes.some((b) => b.shape.startsWith('wedge_top')), `arch builds 5 brushes with wedge_top haunches (${ar.brushes.length})`);
  ok(parseTextMap('arch 0 0 0 16 16 16').errors.length === 1, 'arch that is too small is an error');
  const trn = parseTextMap('terrain -256 -256 -16 256 256 0 preset=crater amp=64 power=3');
  ok(trn.errors.length === 0 && trn.brushes[0]?.disp?.power === 3 && trn.brushes[0]?.disp?.heights.length === 81 && trn.brushes[0]?.material === 'NATURE/GRASSFLOOR002A', 'terrain builds power=3 displacement brush');

  // smart checkScene rules
  const chkBad = checkScene(normalizeScene({
    brushes: [
      { id: 'w1', pos: [0, -8, 0], size: [256, 16, 256], material: 'CONCRETE/CONCRETEFLOOR001A', shape: 'box' },
      { id: 'd1', pos: [0, 56, 0], size: [64, 112, 8], material: 'METAL/METALWALL001A', shape: 'box', ent: { classname: 'func_door', props: { targetname: 'lonely_door', spawnflags: '0' }, outputs: '' } },
      { id: 'fd1', pos: [80, 32, 0], size: [16, 64, 16], material: 'CONCRETE/CONCRETEWALL001A', shape: 'box', ent: { classname: 'func_detail', props: { targetname: 'det1' }, outputs: '' } }
    ],
    entities: [
      { id: 'mk1', classname: 'npc_maker', pos: [0, 16, 0], size: [16, 16, 16], props: { targetname: 'dup', NPCType: 'bad_type' }, outputs: '' },
      { id: 'mk2', classname: 'info_target', pos: [32, 16, 0], size: [16, 16, 16], props: { targetname: 'dup' }, outputs: '' }
    ]
  }));
  ok(chkBad.some((i) => i.level === 'warn' && /lonely_door/.test(i.text)), 'checkScene flags unreachable func_door');
  ok(chkBad.some((i) => i.level === 'warn' && /NPCType/.test(i.text)), 'checkScene flags invalid npc_maker NPCType');
  ok(chkBad.some((i) => i.level === 'info' && /dup/.test(i.text)), 'checkScene notes duplicate targetname');
  ok(chkBad.some((i) => i.level === 'info' && /func_detail/.test(i.text)), 'checkScene notes func_detail targetname/IO ignored');

  // HL2 SP ladder prefab & checks
  const lad = parseTextMap('prefab ladder 100 200 16 rot=90');
  const ladUse = lad.entities.find((e) => e.classname === 'func_useableladder');
  const ladDismount = lad.entities.filter((e) => e.classname === 'info_ladder_dismount');
  ok(lad.errors.length === 0 && lad.brushes.length === 17 && !lad.brushes.some((b) => b.ent?.classname === 'func_ladder'), `ladder prefab has 2 rails + 15 rungs and no func_ladder (${lad.brushes.length})`);
  ok(!!ladUse && ladDismount.length === 2, 'ladder prefab includes func_useableladder and 2 info_ladder_dismount points');
  const lp0 = (ladUse?.props.point0 ?? '').split(/\s+/).map(Number);
  const lp1 = (ladUse?.props.point1 ?? '').split(/\s+/).map(Number);
  ok(lp0.length === 3 && lp1.length === 3 && near(lp0[2], 16, 0.5) && near(lp1[2], 272, 0.5) && near(lp0[0], lp1[0], 0.01) && near(lp0[1], lp1[1], 0.01) && lp0[0] > 100, `prefab ladder rot=90 shifts and rotates point0/point1 (${ladUse?.props.point0} -> ${ladUse?.props.point1})`);
  const ladChk = checkScene(normalizeScene({
    brushes: [
      { id: 'fl1', pos: [0, 64, 0], size: [16, 128, 32], material: 'TOOLS/TOOLSINVISIBLELADDER', shape: 'box', ent: { classname: 'func_ladder', props: {}, outputs: '' } }
    ],
    entities: [
      { id: 'ul1', classname: 'func_useableladder', pos: [0, 64, 0], size: [16, 16, 16], props: { point0: '0 0 0', point1: '0 0 0' }, outputs: '' }
    ]
  }));
  ok(ladChk.some((i) => i.level === 'warn' && /func_ladder/.test(i.text)), 'checkScene warns on brush func_ladder for HL2 SP');
  ok(ladChk.some((i) => i.level === 'warn' && /point0 and point1/.test(i.text)), 'checkScene warns on degenerate func_useableladder endpoints');

  // the single instruction file must describe everything the parser and the editor really have
  const line = (re: string): boolean => new RegExp(`^- ${re}( \\[brush\\])?( \\||$)`, 'm').test(doc);
  const missingClasses = Object.keys(ENTITY_DEFS).filter((c) => !line(c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  ok(missingClasses.length === 0, `AI_INSTRUCTIONS.md lists every entity class (missing: ${missingClasses.join(', ')})`);
  const stale = [...doc.matchAll(/^- ([a-z_0-9]+)( \[brush\])? \|/gm)].map((x) => x[1]).filter((c) => !ENTITY_DEFS[c]);
  ok(stale.length === 0, `AI_INSTRUCTIONS.md lists no class the editor does not have (stale: ${stale.join(', ')})`);
  ok(PREFABS.every((p) => doc.includes(`- ${p.id}:`)), 'AI_INSTRUCTIONS.md lists every prefab id');
  ok(MATERIALS.every((m) => doc.includes(m)), 'AI_INSTRUCTIONS.md lists every built-in material');
  const matLine = doc.match(/^Built-in palette:\n([^\n]+)/m)?.[1] ?? '';
  const matTokens = matLine.split(',').map((s) => s.trim()).filter(Boolean);
  ok(matTokens.length === new Set(matTokens).size && matTokens.length === MATERIALS.length, `AI_INSTRUCTIONS.md material palette has no duplicates (${matTokens.length}/${MATERIALS.length})`);
  const shapeFamilies = ['box', 'wedge0..3', 'wedge_top0..3', 'prism0..3', 'cyl8/12/16/24', 'cone8/12/16', 'pyramid', 'gable0/1'];
  ok(shapeFamilies.every((sf) => doc.includes(sf)) && SHAPES.length === 23, 'AI_INSTRUCTIONS.md documents every shape family');
  ok(!doc.includes('cititzentype') && doc.includes('citizentype=1') && ENTITY_DEFS.npc_citizen.props.citizentype === '1', 'npc_citizen uses citizentype without typo');
  ok(['meta ', 'brush ', 'room ', 'wall ', 'stairs ', 'ramp ', 'arch ', 'terrain ', 'note ', 'pipe ', 'repeat ', 'ent ', 'bent ', 'out ', 'prefab '].every((c) => new RegExp(`^${c}`, 'm').test(doc)), 'AI_INSTRUCTIONS.md documents every command');
  const triggersSec = doc.split('Brush: Triggers:')[1]?.split('## ')[0] ?? '';
  ok(['move_rope', 'color_correction', 'path_track', 'func_tracktrain'].every((c) => !triggersSec.includes(`- ${c}`)), 'AI_INSTRUCTIONS.md places v1.0.0 entities in their proper categories');
  ok(doc.includes('## Direct MCP Mode') && doc.includes('Box face indices for face='), 'AI_INSTRUCTIONS.md documents Direct MCP Mode and face indices');
  ok(doc.includes('## How to work') && !doc.includes('## Current map') && !doc.includes('## Your task'), 'the file is self-contained (no map-specific sections)');
}

// ============================================================ Logic graph
console.log('Logic graph');
{
  const ent = (id: string, classname: string, props: Record<string, string>, outputs = ''): Entity => ({ id, classname, pos: [0, 0, 0], size: [16, 16, 16], props, outputs });
  const scene = {
    brushes: [] as Brush[],
    entities: [
      ent('t', 'logic_auto', {}, 'OnMapSpawn,relay,Trigger,,1.5,1'),
      ent('r', 'logic_relay', { targetname: 'relay' }, 'OnTrigger,door*,Open,,0.5,-1\nOnTrigger,ghost,Kill,,0,1\nOnTrigger,!activator,Kill'),
      ent('d1', 'func_door', { targetname: 'door_a' }, 'OnOpen,lamp,TurnOn,,0,1'),
      ent('d2', 'func_door', { targetname: 'door_b' }),
      ent('l', 'light', { targetname: 'lamp' }),
      ent('x', 'logic_relay', { targetname: 'loop_a' }, 'OnTrigger,loop_b,Trigger,,0,-1'),
      ent('y', 'logic_relay', { targetname: 'loop_b' }, 'OnTrigger,loop_a,Trigger,,0,-1'),
      ent('p', 'logic_relay', { targetname: 'tick_a' }, 'OnTrigger,tick_b,Trigger,,1,-1'),
      ent('q', 'logic_relay', { targetname: 'tick_b' }, 'OnTrigger,tick_a,Trigger,,1,-1'),
      ent('lonely', 'info_target', { targetname: 'nothing' })
    ]
  };
  const g = buildGraph(scene);
  const ids = [...g.nodes.keys()];
  ok(!g.nodes.has('lonely'), 'isolated entities are hidden by default');
  ok(buildGraph(scene, { includeIsolated: true }).nodes.has('lonely'), 'includeIsolated shows named isolated entities');
  ok(buildGraph(scene, { alwaysIds: ['lonely'] }).nodes.has('lonely'), 'alwaysIds keeps the selected node');
  const wild = g.edges.filter((e) => e.from === 'r' && e.conn.target === 'door*');
  ok(wild.length === 2 && wild.every((e) => e.wildcard), 'wildcard target fans out to both doors');
  ok(g.edges.some((e) => e.to === 'missing:ghost' && e.level === 'error'), 'unknown target is an error edge');
  ok(g.nodes.get('missing:ghost')?.kind === 'missing', 'missing target gets a ghost node');
  ok(ids.includes('special:!activator'), 'special targets get a node');
  ok(g.issues.some((i) => i.level === 'error' && i.text.includes('ghost')), 'missing target is listed in issues');
  const instant = g.edges.filter((e) => e.from === 'x' || e.from === 'y');
  ok(instant.every((e) => e.inCycle && e.level === 'warn'), 'zero-delay unlimited loop is flagged as warning');
  ok(g.issues.some((i) => i.level === 'warn' && /Instant loop/.test(i.text)), 'instant loop appears in issues');
  const tick = g.edges.filter((e) => e.from === 'p' || e.from === 'q');
  ok(tick.every((e) => e.inCycle && e.level !== 'warn'), 'delayed loop is only informational');
  ok(!g.edges.filter((e) => e.from === 't').some((e) => e.inCycle), 'non-loop edges are not marked');
  ok(g.edges.find((e) => e.from === 't')?.once === true && near(g.edges.find((e) => e.from === 't')!.delay, 1.5), 'delay and refires are parsed');
  ok(g.edges.find((e) => e.conn.input === 'Open')?.level === 'ok', 'known input on known class is ok');

  const hint = buildGraph({ brushes: [], entities: [ent('a', 'func_door', { targetname: 'dd' }, 'OnOpen,zz,Explode'), ent('b', 'npc_zombie', { targetname: 'zz' })] });
  ok(hint.edges[0].level === 'hint', 'unknown input on a class with a known list is only a hint');

  // layout
  const lay = layoutGraph(g);
  const boxes = [...lay.entries()];
  let overlap = false;
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i][1];
      const b = boxes[j][1];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlap = true;
    }
  ok(!overlap, 'layout has no overlapping nodes');
  ok(lay.get('t')!.x < lay.get('r')!.x && lay.get('r')!.x < lay.get('d1')!.x && lay.get('d1')!.x < lay.get('l')!.x, 'layers run left to right along the flow');
  ok([...g.nodes.keys()].every((id) => lay.has(id)), 'every node gets a position');

  // trace
  const tr = traceCascade(g, 't');
  const names = tr.map((s) => `${s.to}:${s.input}@${s.t}`);
  ok(names[0] === 'r:Trigger@1.5', `trace starts with relay trigger at 1.5s (${names[0]})`);
  ok(tr.some((s) => s.to === 'd1' && s.input === 'Open' && near(s.t, 2)), 'relay → door Open after 0.5s more');
  ok(tr.some((s) => s.to === 'l' && s.input === 'TurnOn'), 'door Open → OnOpen → lamp TurnOn is followed');
  ok(traceCascade(g, 'x').length < 200, 'instant loops do not blow the trace up');

  // line-safe editing
  const text = '// comment\nOnTrigger,a,Open,,0,-1\nbroken line\nOnTrigger,b,Close,,2,1\n';
  ok(splitLines(text).filter((l) => l.rowIdx >= 0).length === 2, 'splitLines indexes only valid rows');
  const edited = editRow(text, 1, { output: 'OnTrigger', target: 'c', input: 'Close', param: '', delay: '2', refires: '1' });
  ok(edited.includes('// comment') && edited.includes('broken line') && edited.includes('OnTrigger,c,Close,,2,1'), 'editRow keeps comments and broken lines');
  ok(!editRow(text, 0, null).includes('OnTrigger,a,Open') && editRow(text, 0, null).includes('OnTrigger,b,Close'), 'editRow(null) deletes only that row');
  ok(appendRow('', { output: 'O', target: 't', input: 'I', param: '', delay: '0', refires: '-1' }) === 'O,t,I,,0,-1', 'appendRow on empty text');
  ok(renameTargetInText('OnTrigger,Door,Open\nOnTrigger,other,Open', 'door', 'new').startsWith('OnTrigger,new,Open'), 'rename retargets case-insensitively');
  ok(uniqueName('relay', ['relay', 'relay_2']) === 'relay_3' && uniqueName('x', []) === 'x', 'uniqueName');

  // real prefab graph builds without errors
  const doorBtn = PREFABS.find((p) => p.id === 'door_button')!.build();
  const pg = buildGraph({ brushes: doorBtn.brushes, entities: doorBtn.entities });
  ok(pg.edges.length >= 1 && !pg.issues.some((i) => i.level === 'error'), 'door+button prefab: connected graph, no errors');
  ok(pg.nodes.size === 2, `door+button prefab has 2 nodes (${pg.nodes.size})`);
}


// ============================================================ KeyValues / VMT
console.log('KeyValues');
{
  const kv = parseKv('"GameInfo"\n{\n  game "My Mod" // comment\n  FileSystem { SearchPaths { Game |gameinfo_path|. \n game+mod "hl2/hl2_misc.vpk" [$WIN32] } }\n}');
  ok(kv.length === 1 && kv[0][0] === 'GameInfo', 'root key');
  const body = kv[0][1] as [string, any][];
  ok(body.find((p) => p[0] === 'game')?.[1] === 'My Mod', 'quoted value with trailing comment');
  const sp = (((body.find((p) => p[0] === 'FileSystem')![1] as any[]).find((p) => p[0] === 'SearchPaths')![1]) as [string, string][]);
  ok(sp.length === 2 && sp[0][1] === '|gameinfo_path|.' && sp[1][1] === 'hl2/hl2_misc.vpk', 'duplicate keys and conditionals survive');
  const v = parseVmt('"LightmappedGeneric" { "$basetexture" "Concrete\\ConcreteFloor001a" "$surfaceprop" "concrete" }');
  ok(v?.shader === 'lightmappedgeneric' && v.params['$basetexture'] === 'Concrete\\ConcreteFloor001a', 'vmt params are lower-cased keys');
  const patch = parseVmt('"patch" { "include" "materials/a/b.vmt" "replace" { "$color" "[1 0 0]" } }');
  ok(patch?.include === 'materials/a/b.vmt' && patch.params['$color'] === '[1 0 0]', 'patch include and replace block');
}

// ============================================================ VTF
console.log('VTF');
function vtfBuf(w: number, h: number, fmt: number, mips: Buffer[]): Uint8Array {
  const head = Buffer.alloc(80);
  head.write('VTF\0', 0, 'latin1');
  head.writeUInt32LE(7, 4);
  head.writeUInt32LE(2, 8);
  head.writeUInt32LE(80, 12);
  head.writeUInt16LE(w, 16);
  head.writeUInt16LE(h, 18);
  head.writeUInt16LE(1, 24);
  head.writeInt32LE(fmt, 52);
  head[56] = mips.length;
  head.writeInt32LE(-1, 57);
  head.writeUInt16LE(1, 63);
  return new Uint8Array(Buffer.concat([head, ...mips.slice().reverse()])); // smallest mip first
}
const dxt1Solid = (w: number, h: number, c565: number): Buffer => {
  const n = Math.max(1, w >> 2) * Math.max(1, h >> 2);
  const b = Buffer.alloc(n * 8);
  for (let i = 0; i < n; i++) b.writeUInt16LE(c565, i * 8);
  return b;
};
{
  // 256x128 DXT1, mips: red, green, blue, ... only the first three matter
  const mips = [dxt1Solid(256, 128, 0xf800), dxt1Solid(128, 64, 0x07e0), dxt1Solid(64, 32, 0x001f), dxt1Solid(32, 16, 0xffff), dxt1Solid(16, 8, 0), dxt1Solid(8, 4, 0), dxt1Solid(4, 2, 0), dxt1Solid(2, 1, 0), dxt1Solid(1, 1, 0)];
  const t = decodeVtf(vtfBuf(256, 128, 13, mips), 128)!;
  ok(t && t.w === 128 && t.h === 64, `DXT1 picks the 128-wide mip (${t?.w}x${t?.h})`);
  ok(t && t.data[0] === 0 && t.data[1] >= 250 && t.data[2] === 0 && t.data[3] === 255, 'DXT1 colour of that mip is green');
  const small = decodeVtf(vtfBuf(256, 128, 13, mips), 64)!;
  ok(small.w === 64 && small.data[2] >= 250 && small.data[0] === 0, 'smaller request picks the blue mip');

  // 512x512 BGR888: full size larger than maxDim gets downscaled
  const bgr = (w: number, h: number, r: number, g: number, b: number): Buffer => {
    const x = Buffer.alloc(w * h * 3);
    for (let i = 0; i < w * h; i++) x.set([b, g, r], i * 3);
    return x;
  };
  const big = decodeVtf(vtfBuf(512, 512, 3, [bgr(512, 512, 10, 20, 30)]), 128)!;
  ok(big.w === 128 && big.h === 128 && big.data[0] === 10 && big.data[1] === 20 && big.data[2] === 30, 'BGR888 is decoded and downscaled to 128');

  // DXT5 with alpha 100 everywhere (a0=200, a1=100, index 1)
  const blk = Buffer.alloc(16);
  blk[0] = 200;
  blk[1] = 100;
  let bits = 0n;
  for (let i = 0; i < 16; i++) bits |= 1n << BigInt(3 * i);
  for (let k = 0; k < 6; k++) blk[2 + k] = Number((bits >> BigInt(8 * k)) & 0xffn);
  blk.writeUInt16LE(0xf800, 8);
  const d5 = decodeVtf(vtfBuf(4, 4, 15, [blk]), 128)!;
  ok(d5.data[3] === 100 && d5.data[0] >= 250, `DXT5 alpha block (${d5?.data[3]})`);

  // RGBA8888 4x4 and BGRA8888
  const rgba = Buffer.alloc(64);
  for (let i = 0; i < 16; i++) rgba.set([1, 2, 3, 4], i * 4);
  const r0 = decodeVtf(vtfBuf(4, 4, 0, [rgba]))!;
  ok(r0.data[0] === 1 && r0.data[1] === 2 && r0.data[2] === 3 && r0.data[3] === 4, 'RGBA8888 order');
  const b0 = decodeVtf(vtfBuf(4, 4, 12, [rgba]))!;
  ok(b0.data[0] === 3 && b0.data[2] === 1 && b0.data[3] === 4, 'BGRA8888 order');

  ok(decodeVtf(new Uint8Array([1, 2, 3])) === null, 'garbage is rejected');
  ok(decodeVtf(vtfBuf(4, 4, 24, [Buffer.alloc(128)])) === null, 'HDR formats are reported as unsupported');
  ok(imageSize(13, 1, 1) === 8 && imageSize(15, 8, 8) === 64 && imageSize(3, 2, 2) === 12, 'imageSize');
}

// ============================================================ VPK + search paths + asset store
console.log('VPK & assets');
function buildVpk(dir: string, name: string, files: { path: string; data: Buffer; preload?: number; embedded?: boolean }[]): void {
  const byExt = new Map<string, Map<string, { name: string; f: (typeof files)[0] }[]>>();
  for (const f of files) {
    const slash = f.path.lastIndexOf('/');
    const d = slash < 0 ? ' ' : f.path.slice(0, slash);
    const file = f.path.slice(slash + 1);
    const dot = file.lastIndexOf('.');
    const ext = dot < 0 ? ' ' : file.slice(dot + 1);
    const nm = dot < 0 ? file : file.slice(0, dot);
    if (!byExt.has(ext)) byExt.set(ext, new Map());
    const dm = byExt.get(ext)!;
    if (!dm.has(d)) dm.set(d, []);
    dm.get(d)!.push({ name: nm, f });
  }
  const tree: Buffer[] = [];
  const z = Buffer.from([0]);
  const archive: Buffer[] = [];
  const embedded: Buffer[] = [];
  let archOff = 0;
  let embOff = 0;
  for (const [ext, dm] of byExt) {
    tree.push(Buffer.from(ext), z);
    for (const [d, list] of dm) {
      tree.push(Buffer.from(d), z);
      for (const { name: nm, f } of list) {
        const pre = Math.min(f.preload ?? 0, f.data.length);
        const rest = f.data.subarray(pre);
        const e = Buffer.alloc(18);
        e.writeUInt32LE(0, 0);
        e.writeUInt16LE(pre, 4);
        e.writeUInt16LE(f.embedded ? 0x7fff : 0, 6);
        e.writeUInt32LE(f.embedded ? embOff : archOff, 8);
        e.writeUInt32LE(rest.length, 12);
        e.writeUInt16LE(0xffff, 16);
        tree.push(Buffer.from(nm), z, e, f.data.subarray(0, pre));
        if (f.embedded) (embedded.push(rest), (embOff += rest.length));
        else (archive.push(rest), (archOff += rest.length));
      }
      tree.push(z);
    }
    tree.push(z);
  }
  tree.push(z);
  const t = Buffer.concat(tree);
  const head = Buffer.alloc(28);
  head.writeUInt32LE(0x55aa1234, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(t.length, 8);
  writeFileSync(join(dir, `${name}_dir.vpk`), Buffer.concat([head, t, ...embedded]));
  if (archive.length) writeFileSync(join(dir, `${name}_000.vpk`), Buffer.concat(archive));
}

const tmp = mkdtempSync(join(tmpdir(), 'srcoop-assets-'));
try {
  const root = join(tmp, 'SDK Base');
  const hl2 = join(root, 'hl2');
  const mod = join(tmp, 'sourcemods', 'mygame');
  mkdirSync(hl2, { recursive: true });
  mkdirSync(join(mod, 'materials', 'srcoop'), { recursive: true });
  mkdirSync(join(mod, 'models'), { recursive: true });

  const mdl = Buffer.alloc(200);
  mdl.write('IDST', 0, 'latin1');
  [-16, -16, 0, 16, 16, 72].forEach((v, i) => mdl.writeFloatLE(v, 104 + i * 4));
  const tex = vtfBuf(256, 256, 13, [dxt1Solid(256, 256, 0xf800), dxt1Solid(128, 128, 0x07e0), dxt1Solid(64, 64, 0x001f), dxt1Solid(32, 32, 0), dxt1Solid(16, 16, 0), dxt1Solid(8, 8, 0), dxt1Solid(4, 4, 0), dxt1Solid(2, 2, 0), dxt1Solid(1, 1, 0)]);
  const wav = Buffer.from('RIFF....WAVEfmt demo-sound-bytes');
  buildVpk(hl2, 'test', [
    { path: 'materials/concrete/wall1.vmt', data: Buffer.from('"LightmappedGeneric"\n{\n"$basetexture" "Concrete/Wall1"\n}'), preload: 10 },
    { path: 'materials/concrete/wall1.vtf', data: Buffer.from(tex) },
    { path: 'materials/glass/pane.vmt', data: Buffer.from('"patch" { "include" "materials/concrete/wall1.vmt" "replace" { "$color" "[1 1 1]" } }') },
    { path: 'models/props/barrel.mdl', data: mdl },
    { path: 'models/props/barrel.dx90.vtx', data: Buffer.from('x') },
    { path: 'sound/ambient/hum.wav', data: wav, embedded: true },
    { path: 'scripts/ignored.txt', data: Buffer.from('x') }
  ]);
  writeFileSync(join(mod, 'gameinfo.txt'), '"GameInfo"\n{\n game "t"\n FileSystem\n {\n  SearchPaths\n  {\n   Game |gameinfo_path|.\n   Game |all_source_engine_paths|hl2/test.vpk\n   Game |all_source_engine_paths|hl2/missing.vpk\n   platform |all_source_engine_paths|platform/platform_misc.vpk\n   Game |gameinfo_path|addons/*\n  }\n }\n}');
  writeFileSync(join(mod, 'materials', 'srcoop', 'blue.vmt'), '"VertexLitGeneric" { "$basetexture" "concrete/wall1" "$color" "[0 0 1]" }');
  writeFileSync(join(mod, 'models', 'mine.mdl'), mdl);

  // raw reader
  const v = new VpkArchive(join(hl2, 'test_dir.vpk'));
  ok(v.has('materials/concrete/wall1.vmt') && v.entries.size === 7, `vpk lists every file (${v.entries.size})`);
  ok(v.read('materials/concrete/wall1.vmt')!.toString().startsWith('"LightmappedGeneric"'), 'vpk read with preload bytes + archive data');
  ok(v.read('sound/ambient/hum.wav')!.equals(wav), 'vpk read of data embedded in the _dir file');
  ok(v.read('MATERIALS/Concrete/WALL1.vmt', 4)!.length === 4, 'maxBytes limit and case-insensitive lookup');
  ok(v.read('nope.txt') === null, 'missing file is null');
  ok(new VpkArchive(join(hl2, 'test_dir.vpk'), (p) => p.endsWith('.wav')).entries.size === 1, 'keep() filters while parsing');

  // search paths
  const sp = resolveSearchPaths(readFileSync(join(mod, 'gameinfo.txt'), 'utf8'), mod, [root]);
  ok(sp[0].kind === 'dir' && sp[0].path === mod, 'mod folder is searched first');
  ok(sp.some((p) => p.kind === 'vpk' && p.path.endsWith('test_dir.vpk')), '|all_source_engine_paths| vpk resolves to the _dir file');
  ok(!sp.some((p) => p.path.includes('missing')) && !sp.some((p) => p.path.includes('*')), 'missing archives and wildcards are skipped');
  const fb = resolveSearchPaths(null, mod, [root]);
  ok(fb.some((p) => p.kind === 'vpk' && p.path.endsWith('test_dir.vpk')) && fb.some((p) => p.path === hl2), 'without gameinfo the base game folders are used');

  // asset store
  const store = new AssetStore();
  const idx = store.build(mod, [root]);
  ok(idx.sources[0].kind === 'mod' && idx.sources.length === 2, `sources: mod + 1 vpk (${idx.sources.length})`);
  ok(idx.materials.map((m) => m.p).join() === 'concrete/wall1,glass/pane,srcoop/blue', `materials listed and sorted (${idx.materials.map((m) => m.p)})`);
  ok(idx.materials.find((m) => m.p === 'srcoop/blue')?.s === 0 && idx.materials.find((m) => m.p === 'concrete/wall1')?.s === 1, 'each asset knows its source');
  ok(idx.models.map((m) => m.p).join() === 'models/mine.mdl,models/props/barrel.mdl', 'models: only .mdl files');
  ok(idx.sounds.length === 1 && idx.sounds[0].p === 'ambient/hum.wav', 'sounds are listed relative to sound/');
  const th = store.thumb('concrete/wall1')!;
  ok(th && th.w === 128 && th.h === 128 && th.data[1] >= 250 && th.data[0] === 0, 'thumbnail decoded from VPK (green mip)');
  ok(store.thumb('srcoop/blue')?.w === 128, 'loose vmt in the mod resolves its $basetexture from the VPK');
  ok(store.thumb('glass/pane')?.w === 128, 'patch material follows include');
  ok(store.thumb('does/not/exist') === null, 'unknown material has no thumbnail');
  const bb = store.modelBounds('models/props/barrel.mdl')!;
  ok(bb && bb.min[0] === -16 && bb.max[2] === 72, 'model bounds from the mdl header');
  ok(store.modelBounds('models/mine.mdl')?.max[0] === 16, 'loose model in the mod works too');
  ok(store.sound('ambient/hum.wav')!.equals(wav), 'sound bytes');
  ok(store.has('materials/concrete/wall1.vtf') && !store.has('materials/zzz.vtf'), 'has()');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// ============================================================ v0.7.0: VTF encoder, SAT collision, optimize/nav/areaportal
console.log('v0.7.0 modules');
{
  // encodeVtfRgba roundtrip (including non-POT resize to power of two)
  const srcW = 6;
  const srcH = 4;
  const px = new Uint8Array(srcW * srcH * 4);
  for (let i = 0; i < srcW * srcH; i++) px.set([20, 140, 220, 255], i * 4);
  const vtf = encodeVtfRgba(srcW, srcH, px, true);
  const dec = decodeVtf(vtf, 128)!;
  ok(!!dec && dec.w === 8 && dec.h === 4 && dec.data[0] === 20 && dec.data[1] === 140 && dec.data[2] === 220 && dec.data[3] === 255, `encodeVtfRgba roundtrip (${dec?.w}x${dec?.h})`);

  // SAT convex collision (rotated box + cylinder + wedge)
  const rotBox = worldSolidForBrush({
    pos: [0, 32, 0],
    size: [128, 64, 32],
    shape: 'box',
    rot: [0, 45, 0]
  });
  ok(aabbIntersectsConvex([-16, 0, -16], [16, 72, 16], rotBox), 'SAT hits center of 45-deg rotated box');
  ok(!aabbIntersectsConvex([52, 0, 52], [84, 72, 84], rotBox), 'SAT misses empty AABB corner of 45-deg rotated box');
  ok(near(convexSurfaceY(0, 0, 12, rotBox, 0), 64, 0.2), 'convexSurfaceY returns top of rotated box');
  const cyl = worldSolidForBrush({ pos: [0, 32, 0], size: [64, 64, 64], shape: 'cyl12' });
  ok(!aabbIntersectsConvex([26, 0, 26], [42, 72, 42], cyl), 'SAT misses empty corner outside cylinder');
  ok(uniqueVertices(rotBox).length === 8, 'uniqueVertices deduplicates rotated box corners');

  // autoNodrawOccluded: two adjacent slabs share one fully occluded face on each side
  const nodrawRes = autoNodrawOccluded({
    version: 2,
    meta: { skyname: 'sky_day01_01' },
    brushes: [
      { id: 'a', pos: [0, 32, 0], size: [64, 64, 64], material: 'CONCRETE/CONCRETEWALL001A', shape: 'box' },
      { id: 'b', pos: [64, 32, 0], size: [64, 64, 64], material: 'CONCRETE/CONCRETEWALL001A', shape: 'box' }
    ],
    entities: []
  });
  ok(nodrawRes.changedFaces === 2 && nodrawRes.patches.length === 2, `autoNodrawOccluded marks shared hidden faces (${nodrawRes.changedFaces})`);

  // generateInfoNodes: sealed room gets ground info_node(s) inside, not on roof
  const room = parseTextMap('room -256 -256 -16 256 256 192 CONCRETE/CONCRETEWALL001A');
  const navNodes = generateInfoNodes(normalizeScene({ brushes: room.brushes, entities: [] }), 256);
  ok(navNodes.length >= 1 && navNodes.every((n) => n.pos[1] > 0 && n.pos[1] < 192), `generateInfoNodes places nodes inside sealed room (${navNodes.length})`);

  // checkAreaportalBrush: floating portal warns, sealed doorway passes
  const apFloat = checkAreaportalBrush(
    { id: 'ap1', pos: [0, 56, 0], size: [64, 112, 8], material: 'TOOLS/TOOLSAREAPORTAL', shape: 'box', ent: { classname: 'func_areaportal', props: {}, outputs: '' } },
    room.brushes
  );
  ok(typeof apFloat === 'string' && /areaportal/.test(apFloat), 'checkAreaportalBrush warns on floating portal');
  const apOk = checkAreaportalBrush(
    { id: 'ap2', pos: [0, 56, 0], size: [64, 112, 8], material: 'TOOLS/TOOLSAREAPORTAL', shape: 'box', ent: { classname: 'func_areaportal', props: {}, outputs: '' } },
    [
      { id: 'fl', pos: [0, -8, 0], size: [256, 16, 64], material: 'CONCRETE/CONCRETEFLOOR001A', shape: 'box' },
      { id: 'lt', pos: [0, 120, 0], size: [256, 16, 64], material: 'CONCRETE/CONCRETEWALL001A', shape: 'box' },
      { id: 'lw', pos: [-64, 56, 0], size: [64, 112, 64], material: 'CONCRETE/CONCRETEWALL001A', shape: 'box' },
      { id: 'rw', pos: [64, 56, 0], size: [64, 112, 64], material: 'CONCRETE/CONCRETEWALL001A', shape: 'box' }
    ]
  );
  ok(apOk === null, `checkAreaportalBrush accepts sealed doorway portal (${apOk})`);

  // collectSceneAssetRefs gathers materials (incl. faceMats), models, and ambient_generic sounds
  const refs = collectSceneAssetRefs({
    version: 2,
    meta: { skyname: 'sky_day01_01' },
    brushes: [
      { id: 'r1', pos: [0, 0, 0], size: [64, 64, 64], material: 'SRCOOP/CUSTOM_WALL', faceMats: { 0: 'BRICK/BRICKWALL003A', 1: 'TOOLS/TOOLSNODRAW' }, shape: 'box' }
    ],
    entities: [
      { id: 'p1', classname: 'prop_static', pos: [0, 0, 0], size: [16, 16, 16], props: { model: 'models/props_c17/oildrum001.mdl' }, outputs: '' },
      { id: 's1', classname: 'ambient_generic', pos: [0, 0, 0], size: [16, 16, 16], props: { message: 'sound/ambient/hum.wav' }, outputs: '' }
    ]
  });
  ok(refs.materials.includes('srcoop/custom_wall') && refs.materials.includes('brick/brickwall003a') && !refs.materials.includes('tools/toolsnodraw'), 'collectSceneAssetRefs filters tools/* and keeps faceMats');
  ok(refs.models[0] === 'models/props_c17/oildrum001.mdl' && refs.sounds[0] === 'ambient/hum.wav', 'collectSceneAssetRefs collects models and sounds');
}

// ============================================================ v0.8.0: MDL parser, compile log, disp alphas, decals, 3D skybox, node links, hint/skip
console.log('v0.8.0 modules');
{
  // Synthetic valid MDL + VVD + DX90.VTX triangle triplet
  const mdl = Buffer.alloc(640);
  mdl.write('IDST', 0, 'latin1');
  const texBase = 320;
  const dirBase = 400;
  const bpBase = 420;
  const modelBase = 440;
  const meshBase = 590; // wait — make buffer big enough for 116B mesh!
  const mdlBig = Buffer.alloc(760);
  mdl.copy(mdlBig);
  mdlBig.writeInt32LE(1, 204); // texture_count
  mdlBig.writeInt32LE(texBase, 208); // texture_offset
  mdlBig.writeInt32LE(1, 212); // texturedir_count
  mdlBig.writeInt32LE(dirBase, 216); // texturedir_offset
  mdlBig.writeInt32LE(1, 232); // bodypart_count
  mdlBig.writeInt32LE(bpBase, 236); // bodypart_offset
  const strBase = 710;
  mdlBig.write('crate\0', strBase, 'latin1');
  mdlBig.write('props_test/\0', strBase + 16, 'latin1');
  mdlBig.writeInt32LE(strBase - texBase, texBase); // mstudiotexture_t.sznameindex (relative to texture)
  mdlBig.writeInt32LE(strBase + 16, dirBase); // cdmaterials pointer (absolute from start)
  mdlBig.writeInt32LE(1, bpBase + 4); // bodypart.nummodels
  mdlBig.writeInt32LE(modelBase - bpBase, bpBase + 12); // bodypart.modelindex
  mdlBig.writeInt32LE(1, modelBase + 72); // model.nummeshes
  mdlBig.writeInt32LE(meshBase - modelBase, modelBase + 76); // model.meshindex
  mdlBig.writeInt32LE(0, meshBase); // mesh.material
  mdlBig.writeInt32LE(0, meshBase + 16); // mesh.vertexoffset

  // VVD (3 vertices)
  const vvd = Buffer.alloc(64 + 3 * 48);
  vvd.write('IDSV', 0, 'latin1');
  vvd.writeInt32LE(4, 4); // version
  vvd.writeInt32LE(1, 12); // numLODs
  vvd.writeInt32LE(3, 16); // numLODVertexes[0]
  vvd.writeInt32LE(0, 48); // numFixups
  vvd.writeInt32LE(64, 56); // vertexDataStart
  const triSrc: [number, number, number][] = [[0, 0, 0], [32, 0, 0], [0, 0, 64]];
  triSrc.forEach(([x, y, z], i) => {
    const o = 64 + i * 48;
    vvd.writeFloatLE(x, o + 16);
    vvd.writeFloatLE(y, o + 20);
    vvd.writeFloatLE(z, o + 24);
    vvd.writeFloatLE(0, o + 28);
    vvd.writeFloatLE(1, o + 32);
    vvd.writeFloatLE(0, o + 36);
    vvd.writeFloatLE(i === 1 ? 1 : 0, o + 40);
    vvd.writeFloatLE(i === 2 ? 1 : 0, o + 44);
  });

  // DX90.VTX v7 (packed headers: 36 + 8 + 8 + 12 + 9 + 25 + 27 + 27 + 6 = 158)
  const vtx = Buffer.alloc(256);
  vtx.writeInt32LE(7, 0); // version
  vtx.writeInt32LE(1, 28); // numBodyParts
  vtx.writeInt32LE(36, 32); // bodyPartOffset
  // BodyPart @ 36 (8B)
  vtx.writeInt32LE(1, 36); // numModels
  vtx.writeInt32LE(8, 40); // modelOffset -> 44
  // Model @ 44 (8B)
  vtx.writeInt32LE(1, 44); // numLODs
  vtx.writeInt32LE(8, 48); // lodOffset -> 52
  // LOD @ 52 (12B)
  vtx.writeInt32LE(1, 52); // numMeshes
  vtx.writeInt32LE(12, 56); // meshOffset -> 64
  // Mesh @ 64 (9B)
  vtx.writeInt32LE(1, 64); // numStripGroups
  vtx.writeInt32LE(9, 68); // stripGroupHeaderOffset -> 73
  // StripGroup @ 73 (25B)
  vtx.writeInt32LE(3, 73); // numVerts
  vtx.writeInt32LE(25, 77); // vertOffset -> 98 (3 * 9 = 27B -> ends at 125)
  vtx.writeInt32LE(3, 81); // numIndices
  vtx.writeInt32LE(52, 85); // indexOffset -> 125 (3 * 2 = 6B -> ends at 131)
  vtx.writeInt32LE(1, 89); // numStrips
  vtx.writeInt32LE(58, 93); // stripOffset -> 131 (27B -> ends at 158)
  // 3x Vertex_t @ 98 (origMeshVertID uint16 @ +4)
  for (let i = 0; i < 3; i++) vtx.writeUInt16LE(i, 98 + i * 9 + 4);
  // 3x index @ 125
  for (let i = 0; i < 3; i++) vtx.writeUInt16LE(i, 125 + i * 2);
  // StripHeader_t @ 131 (tri list flag = 0x01 @ +16)
  vtx.writeInt32LE(3, 131); // numIndices
  vtx.writeInt32LE(0, 135); // indexOffset
  vtx.writeInt32LE(3, 139); // numVerts
  vtx.writeInt32LE(0, 143); // vertOffset
  vtx[131 + 16] = 0x01; // STRIP_IS_TRILIST

  const parsedMdl = parseSourceModel(new Uint8Array(mdlBig), new Uint8Array(vvd), new Uint8Array(vtx));
  ok(!!parsedMdl && parsedMdl.triangles === 1 && parsedMdl.materials[0] === 'props_test/crate', `parseSourceModel decodes triangle & material (${parsedMdl?.triangles} tris, ${parsedMdl?.materials.join(',')})`);
  ok(!!parsedMdl && near(parsedMdl.max[0], 32, 0.01) && near(parsedMdl.max[1], 64, 0.01), 'parseSourceModel converts Source Z-up to Three Y-up');

  // Compile log parser
  const fakeLog = [
    '=== [1/3] vbsp (fast) ===',
    'Entity info_player_start (128.00 -64.00 16.00) leaked!',
    '**** leaked ****',
    '0 seconds elapsed',
    '=== [2/3] vvis (fast) ===',
    'numportals 3200',
    '1 minutes, 5 seconds elapsed',
    '=== [3/3] vrad (fast) ===',
    'brushes 120/8192',
    'brushsides 720/65536',
    'Warning: Bad surface extents on face at (10 20 30)',
    '2.5 seconds elapsed'
  ].join('\n');
  const sum = parseCompileLog(fakeLog);
  ok(sum.leaked && sum.leakEntity === 'info_player_start' && sum.vbspSec === 0 && sum.vvisSec === 65 && near(sum.vradSec ?? -1, 2.5, 0.01), 'parseCompileLog extracts timings & leak');
  ok(sum.numPortals === 3200 && sum.brushes === '120/8192' && sum.issues.some((i) => i.level === 'error' && !!i.pos), 'parseCompileLog extracts budget metrics & clickable coords');

  // Displacement alphas round-trip through VMF export/import
  const dispHeights = new Array(25).fill(12);
  const dispAlphas = new Array(25).fill(0);
  dispAlphas[12] = 200;
  const dispScene = normalizeScene({
    meta: { skyname: 'sky_day01_04' },
    brushes: [{ id: 'd1', pos: [0, 0, 0], size: [256, 32, 256], material: 'NATURE/GRASSFLOOR002A', shape: 'box', disp: { power: 2, heights: dispHeights, alphas: dispAlphas } }],
    entities: [{ id: 'dl1', classname: 'infodecal', pos: [0, 16, 0], size: [16, 16, 16], props: { texture: 'decals/blood1' }, outputs: '' }]
  });
  const dispVmf = exportVmf(dispScene, { grid: 16 });
  const dispRe = importVmf(dispVmf);
  ok(dispRe.scene.brushes[0]?.disp?.alphas?.[12] === 200, `disp.alphas survives VMF round-trip (${dispRe.scene.brushes[0]?.disp?.alphas?.[12]})`);
  ok(sampleDispAlpha(dispScene.brushes[0].disp!, 0.5, 0.5) === 200, 'sampleDispAlpha interpolates center vertex');

  // Decals, overlays, skyname in collectSceneAssetRefs
  const refs2 = collectSceneAssetRefs(dispScene);
  ok(refs2.skyname === 'sky_day01_04' && refs2.materials.includes('decals/blood1'), 'collectSceneAssetRefs picks up skyname and infodecal texture');

  // 3D Skybox shell, info_node links, Hint/Skip cut
  const sky3 = build3DSkyboxShell(dispScene, 16);
  ok(sky3.brushes.length >= 6 && sky3.entities.length === 1 && sky3.entities[0].classname === 'sky_camera' && sky3.entities[0].props.scale === '16', 'build3DSkyboxShell creates sealed shell + sky_camera');
  const nodeLinks = computeInfoNodeLinks({
    version: 2,
    meta: { skyname: 'sky_day01_01' },
    brushes: [],
    entities: [
      { id: 'n1', classname: 'info_node', pos: [0, 8, 0], size: [16, 16, 16], props: {}, outputs: '' },
      { id: 'n2', classname: 'info_node', pos: [256, 8, 0], size: [16, 16, 16], props: {}, outputs: '' },
      { id: 'n3', classname: 'info_node', pos: [2048, 8, 0], size: [16, 16, 16], props: {}, outputs: '' }
    ]
  });
  ok(nodeLinks.length === 1, `computeInfoNodeLinks links close nodes only (${nodeLinks.length})`);
  const hintBrush = makeHintSkipBrush([0, 64, 0], [16, 128, 128], 0);
  ok(hintBrush.faceMats?.[0] === 'TOOLS/TOOLSHINT' && hintBrush.faceMats?.[1] === 'TOOLS/TOOLSSKIP', 'makeHintSkipBrush assigns 1 TOOLSHINT + 5 TOOLSSKIP');
}

// ============================================================ Source GUI Studio
console.log('Source GUI Studio');
{
  const gui = defaultModGui('Test Mod');
  gui.theme = { preset: 'combine', ...GUI_THEME_PRESETS.combine };
  const norm = normalizeModGui(gui, 'Test Mod');
  ok(norm.theme.preset === 'combine' && norm.hud.length >= 8 && norm.menu.length >= 6, 'normalizeModGui preserves presets, menu, and core HUD panels');

  ok(parseSourceCoord('r150', 640) === 490 && parseSourceCoord('c-120', 640) === 200, 'parseSourceCoord handles r/c Source anchors');
  ok(formatSourceCoord(490, 640, 'r') === 'r150' && formatSourceCoord(200, 640, 'c') === 'c-120', 'formatSourceCoord round-trips r/c anchors');
  ok(hexToSourceRgba('#4cc9f0', 255) === '76 201 240 255', 'hexToSourceRgba converts hex to Source RGBA');

  const gm = generateGameMenuRes(norm, 'test_mod');
  ok(gm.res.includes('"GameMenu"') && gm.res.includes('OpenNewGameDialog') && gm.tokens.length === norm.menu.length, 'generateGameMenuRes emits GameMenu.res + tokens');

  const donorHud = `"Resource/HudLayout.res"\n{\n\tHudHealth\n\t{\n\t\t"xpos"\t"16"\n\t\t"ypos"\t"432"\n\t\t"wide"\t"102"\n\t\t"tall"\t"36"\n\t\t"visible"\t"1"\n\t}\n\tHudDamageIndicator\n\t{\n\t\t"xpos"\t"8"\n\t\t"ypos"\t"8"\n\t}\n}\n`;
  norm.hud[0].xpos = '48';
  const patchedHud = patchHudLayoutRes(donorHud, norm);
  ok(patchedHud.includes('"48"') && patchedHud.includes('HudDamageIndicator'), 'patchHudLayoutRes updates target panel and preserves unedited donor panels');

  const donorScheme = `"Scheme"\n{\n\t"Colors"\n\t{\n\t\t"Orange"\t"255 176 0 255"\n\t\t"KeepMe"\t"10 20 30 255"\n\t}\n\t"Fonts"\n\t{\n\t\t"Default"\t"Tahoma"\n\t}\n}\n`;
  const patchedScheme = patchSchemeColors(donorScheme, norm.theme);
  ok(patchedScheme.includes('76 201 240 255') && patchedScheme.includes('"KeepMe"') && patchedScheme.includes('"Default"'), 'patchSchemeColors patches color tokens without breaking fonts');

  const dt = generateDialogTitlesEntries(norm, 'test_mod');
  ok(dt.titlesBlock.includes('DLG_INTRO_01') && dt.tokens.length === 1, 'generateDialogTitlesEntries emits titles.txt block + token');
  const ents = buildDialogEntities(norm.dialogs[0], [0, 0, 0], norm.theme);
  ok(ents[0].classname === 'game_text' && ents[0].props.targetname === 'dlg_intro_01', 'buildDialogEntities creates game_text entity');
  ok(generateLoadingDialogRes(norm).includes('LoadingDialog'), 'generateLoadingDialogRes emits LoadingDialog.res');
}

// ============================================================ v1.0.0 Indie Studio Suite
console.log('v1.0.0 modules');
void (async () => {
  // 1) Per-face UV + align:'face' + per-face lightmap + VMF visgroups round-trip
  const v1Scene = normalizeScene({
    meta: { skyname: 'sky_day01_04', title: 'v1 Test' },
    brushes: [
      {
        id: 'uvb1',
        pos: [0, 0, 0],
        size: [128, 64, 128],
        material: 'CONCRETE/CONCRETEWALL001A',
        shape: 'box',
        layer: 'Architecture',
        faceUvs: { 0: { scale: 0.5, shift: [16, 32], rot: 45, lightmap: 8, align: 'face' } }
      }
    ],
    entities: [
      { id: 'e_vis', classname: 'light', pos: [0, 64, 0], size: [16, 16, 16], props: { _light: '255 255 255 200' }, outputs: '', layer: 'Lighting' }
    ]
  });
  const v1Vmf = exportVmf(v1Scene, { grid: 16 });
  ok(v1Vmf.includes('visgroup') && v1Vmf.includes('Architecture') && v1Vmf.includes('Lighting'), 'exportVmf writes visgroups and editor tags');
  const v1Re = importVmf(v1Vmf);
  ok(v1Re.scene.brushes[0]?.layer === 'Architecture' && v1Re.scene.entities[0]?.layer === 'Lighting', 'VMF round-trip preserves visgroup layers');
  ok(
    !!v1Re.scene.brushes[0]?.faceUvs && Object.values(v1Re.scene.brushes[0].faceUvs).some((u) => u.lightmap === 8 && near(u.scale ?? 0, 0.5, 0.01)),
    'VMF round-trip preserves per-face UV scale & lightmap'
  );

  // 2) Displacement power 4 (17x17=289) + offsets + subdivideDisplacement
  const subDisp = subdivideDisplacement({ power: 3, heights: new Array(81).fill(10), offsets: new Array(81).fill([1, 2, 3]) });
  ok(subDisp.power === 4 && subDisp.heights.length === 289 && subDisp.offsets?.length === 289, 'subdivideDisplacement upgrades power 3 -> 4 (289 verts)');
  const p4Scene = normalizeScene({
    meta: { skyname: 'sky_day01_01' },
    brushes: [{ id: 'dp4', pos: [0, -8, 0], size: [256, 16, 256], material: 'NATURE/GRASSFLOOR002A', shape: 'box', disp: subDisp }],
    entities: []
  });
  const p4Re = importVmf(exportVmf(p4Scene, { grid: 16 }));
  ok(p4Re.scene.brushes[0]?.disp?.power === 4 && p4Re.scene.brushes[0].disp.heights.length === 289, 'power 4 displacement survives VMF round-trip');
  ok(near(p4Re.scene.brushes[0]?.disp?.offsets?.[0]?.[1] ?? 0, 2, 0.05), 'displacement 3D offsets survive VMF round-trip');

  // 3) checkScene displacement leak fix + game-aware func_ladder + estimateMapBudget
  const dispOnlyRoom = normalizeScene({
    meta: { skyname: 'sky_day01_01' },
    brushes: [{ id: 'df1', pos: [0, -8, 0], size: [256, 16, 256], material: 'NATURE/GRASSFLOOR002A', shape: 'box', disp: { power: 2, heights: new Array(25).fill(0) } }],
    entities: [{ id: 'sp1', classname: 'info_player_start', pos: [0, 16, 0], size: [16, 16, 16], props: {}, outputs: '' }]
  });
  const dispChk = checkScene(dispOnlyRoom);
  ok(dispChk.some((i) => /displacement/i.test(i.text) && i.level === 'warn'), 'checkScene warns that displacement does NOT seal leaks');
  const cssScene = normalizeScene({
    meta: { skyname: 'sky_day01_01' },
    brushes: [{ id: 'fl_css', pos: [0, 64, 0], size: [16, 128, 32], material: 'TOOLS/TOOLSINVISIBLELADDER', shape: 'box', ent: { classname: 'func_ladder', props: {}, outputs: '' } }],
    entities: []
  });
  ok(!checkScene(cssScene, { appId: 240 }).some((i) => /func_ladder.*does not work/.test(i.text)), 'checkScene allows func_ladder for CS:S (appId 240)');
  ok(getGameProfile(240).usesBrushLadder && !getGameProfile(220).usesBrushLadder, 'getGameProfile distinguishes CS:S vs HL2 SP');
  const budget = estimateMapBudget(v1Scene);
  ok(budget.brushes === 1 && budget.maxBrushes === 8192 && budget.brushSides === 6 && budget.entities === 1, 'estimateMapBudget reports accurate counts');

  // 4) parseSourceModel skin family remapping
  const smdl = Buffer.alloc(780);
  smdl.write('IDST', 0, 'latin1');
  smdl.writeInt32LE(2, 204); // texture_count = 2
  smdl.writeInt32LE(320, 208); // texture_offset
  smdl.writeInt32LE(1, 212); // texturedir_count
  smdl.writeInt32LE(450, 216); // texturedir_offset
  smdl.writeInt32LE(2, 220); // skinref_count
  smdl.writeInt32LE(2, 224); // skinfamily_count
  smdl.writeInt32LE(460, 228); // skinref_offset
  smdl.writeInt32LE(1, 232); // bodypart_count
  smdl.writeInt32LE(480, 236); // bodypart_offset
  smdl.write('skin_a\0', 720, 'latin1');
  smdl.write('skin_b\0', 730, 'latin1');
  smdl.write('props_t/\0', 740, 'latin1');
  smdl.writeInt32LE(720 - 320, 320); // tex 0 name offset
  smdl.writeInt32LE(730 - 384, 384); // tex 1 name offset
  smdl.writeInt32LE(740, 450); // texturedir
  smdl.writeInt16LE(0, 460); smdl.writeInt16LE(1, 462);
  smdl.writeInt16LE(1, 464); smdl.writeInt16LE(0, 466);
  smdl.writeInt32LE(1, 480 + 4);
  smdl.writeInt32LE(1, 480 + 8);
  smdl.writeInt32LE(500 - 480, 480 + 12);
  smdl.writeInt32LE(1, 500 + 72);
  smdl.writeInt32LE(650 - 500, 500 + 76);
  smdl.writeInt32LE(0, 650);
  smdl.writeInt32LE(0, 650 + 16);
  const svvd = Buffer.alloc(64 + 3 * 48);
  svvd.write('IDSV', 0, 'latin1'); svvd.writeInt32LE(4, 4); svvd.writeInt32LE(1, 12); svvd.writeInt32LE(3, 16); svvd.writeInt32LE(64, 56);
  const svtx = Buffer.alloc(256);
  svtx.writeInt32LE(7, 0); svtx.writeInt32LE(1, 28); svtx.writeInt32LE(36, 32);
  svtx.writeInt32LE(1, 36); svtx.writeInt32LE(8, 40);
  svtx.writeInt32LE(1, 44); svtx.writeInt32LE(8, 48);
  svtx.writeInt32LE(1, 52); svtx.writeInt32LE(12, 56);
  svtx.writeInt32LE(1, 64); svtx.writeInt32LE(9, 68);
  svtx.writeInt32LE(3, 73); svtx.writeInt32LE(25, 77); svtx.writeInt32LE(3, 81); svtx.writeInt32LE(52, 85); svtx.writeInt32LE(1, 89); svtx.writeInt32LE(58, 93);
  for (let i = 0; i < 3; i++) { svtx.writeUInt16LE(i, 98 + i * 9 + 4); svtx.writeUInt16LE(i, 125 + i * 2); }
  svtx.writeInt32LE(3, 131); svtx[131 + 16] = 0x01;
  const skin1 = parseSourceModel(new Uint8Array(smdl), new Uint8Array(svvd), new Uint8Array(svtx), { skin: 1 });
  ok(skin1?.materials[0] === 'props_t/skin_b' && skin1.skinCount === 2, `parseSourceModel remaps skin family (${skin1?.materials[0]})`);

  // 5) encodeVtfAdvanced DXT1/DXT5 + mipmaps + normal map
  const px16 = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 256; i++) { px16[i * 4] = 200; px16[i * 4 + 1] = 80; px16[i * 4 + 2] = 40; px16[i * 4 + 3] = 255; }
  const dxt1Vtf = encodeVtfAdvanced(16, 16, px16, { format: 'dxt1', mipmaps: true });
  const dxt5Vtf = encodeVtfAdvanced(16, 16, px16, { format: 'dxt5', mipmaps: true });
  const dec1 = decodeVtf(dxt1Vtf, 16);
  const dec5 = decodeVtf(dxt5Vtf, 16);
  ok(!!dec1 && dec1.w === 16 && dec1.data[0] > 160 && dec1.data[2] < 80, 'encodeVtfAdvanced DXT1 decodes accurately');
  ok(!!dec5 && dec5.w === 16 && dec5.data[3] === 255, 'encodeVtfAdvanced DXT5 decodes accurately');
  const normRgba = generateNormalMapRgba(16, 16, px16, 2.0);
  ok(normRgba.length === px16.length && normRgba[2] === 255, 'generateNormalMapRgba emits flat tangent-space blue normal on solid color');

  // 6) PRT parser & synthetic VBSP inspector + EntSpy patch round-trip
  const prt = parsePrtFile('PRT1\n2\n1\n3 0 1 (0 0 0) (64 0 0) (64 0 64)\n');
  ok(prt.numClusters === 2 && prt.portals.length === 1 && prt.portals[0].length === 3, 'parsePrtFile parses PRT1 portal polygon');
  const bspBuf = Buffer.alloc(1036 + 64 + 128);
  bspBuf.write('VBSP', 0, 'latin1');
  bspBuf.writeInt32LE(20, 4);
  const entText = '{\n"classname" "worldspawn"\n}\n\0';
  bspBuf.writeInt32LE(1036, 8);
  bspBuf.writeInt32LE(entText.length, 12);
  bspBuf.write(entText, 1036, 'utf8');
  const fname = Buffer.from('materials/custom.vmt', 'utf8');
  const cdOff = 0;
  const pakStart = 1036 + 64;
  bspBuf.writeUInt32LE(0x02014b50, pakStart + cdOff);
  bspBuf.writeUInt32LE(123, pakStart + cdOff + 20);
  bspBuf.writeUInt32LE(456, pakStart + cdOff + 24);
  bspBuf.writeUInt16LE(fname.length, pakStart + cdOff + 28);
  fname.copy(bspBuf, pakStart + cdOff + 46);
  const eocdOff = 46 + fname.length;
  bspBuf.writeUInt32LE(0x06054b50, pakStart + eocdOff);
  bspBuf.writeUInt16LE(1, pakStart + eocdOff + 10);
  bspBuf.writeUInt32LE(cdOff, pakStart + eocdOff + 16);
  bspBuf.writeInt32LE(pakStart, 8 + 40 * 16);
  bspBuf.writeInt32LE(eocdOff + 22, 8 + 40 * 16 + 4);
  const bspInfo = inspectBsp(new Uint8Array(bspBuf));
  ok(bspInfo?.version === 20 && bspInfo.pakFiles[0]?.name === 'materials/custom.vmt', 'inspectBsp reads header & Lump 40 ZIP directory');
  const patchedBsp = patchBspEntities(new Uint8Array(bspBuf), '{\n"classname" "worldspawn"\n"message" "Patched"\n}');
  ok(readBspEntities(patchedBsp)?.includes('Patched') === true && inspectBsp(patchedBsp)?.pakFiles[0]?.name === 'materials/custom.vmt', 'patchBspEntities updates Lump 0 and preserves PAK');

  // 7) OBJ / GLB / SMD / QC model converters
  const objMesh = parseObjMesh('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nusemtl wood\nf 1 2 3 4\n');
  ok(objMesh.triangles.length === 2 && objMesh.materials[0] === 'wood', 'parseObjMesh triangulates quads & tracks material');
  const smd = generateSmdReference(objMesh, 32, true);
  const qc = generateQcFile({ modelName: 'srcoop/test.mdl', smdRef: 'test.smd', cdMaterials: 'models/srcoop/test', staticProp: true });
  ok(smd.includes('triangles') && smd.includes('32.0000') && qc.includes('$staticprop'), 'generateSmdReference & generateQcFile emit valid StudioMDL sources');
  const gltfJson = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    materials: [{ name: 'metal' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }]
  }), 'utf8');
  const jPad = (4 - (gltfJson.length & 3)) & 3;
  const binChunk = Buffer.alloc(36);
  binChunk.writeFloatLE(1, 12); binChunk.writeFloatLE(1, 28);
  const glbBuf = Buffer.alloc(12 + 8 + gltfJson.length + jPad + 8 + binChunk.length);
  glbBuf.writeUInt32LE(0x46546c67, 0); glbBuf.writeUInt32LE(2, 4); glbBuf.writeUInt32LE(glbBuf.length, 8);
  glbBuf.writeUInt32LE(gltfJson.length + jPad, 12); glbBuf.writeUInt32LE(0x4e4f534a, 16);
  gltfJson.copy(glbBuf, 20);
  const bOff = 20 + gltfJson.length + jPad;
  glbBuf.writeUInt32LE(binChunk.length, bOff); glbBuf.writeUInt32LE(0x004e4942, bOff + 4);
  binChunk.copy(glbBuf, bOff + 8);
  const glbMesh = parseGlbMesh(new Uint8Array(glbBuf));
  ok(glbMesh.triangles.length === 1 && glbMesh.materials[0] === 'metal', 'parseGlbMesh decodes glTF 2.0 binary triangle');

  // 8) WAV loop cue, Soundscapes, Color Correction LUT (98304B), Weapon, Skill, Captions
  const wav = Buffer.alloc(44 + 64);
  wav.write('RIFF', 0, 'ascii'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii'); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24); wav.writeUInt32LE(88200, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii'); wav.writeUInt32LE(64, 40);
  const looped = Buffer.from(injectWavLoopCue(new Uint8Array(wav)));
  ok(looped.includes(Buffer.from('cue ', 'ascii')) && looped.includes(Buffer.from('ltxt', 'ascii')), 'injectWavLoopCue appends cue & ltxt loop chunks');
  const lut = generateColorCorrectionLut(CC_PRESETS.horror);
  ok(lut.length === 98304, 'generateColorCorrectionLut emits exact 32x32x32x3 = 98304 byte .raw LUT');
  ok(generateSoundscapesTxt([{ name: 'test.hum', dsp: 1, loopSound: 'ambient/hum.wav', loopVolume: 0.5 }]).includes('playlooping'), 'generateSoundscapesTxt emits playlooping block');
  ok(generateSkillCfg(SKILL_PRESETS.hardcore).includes('sk_zombie_health 75'), 'generateSkillCfg emits skill cvars');
  ok(generateWeaponScript({ classname: 'weapon_pistol', printName: 'P', bucket: 1, bucketPos: 0, clipSize: 18, defaultClip: 18, primaryAmmo: 'Pistol', damage: 10, viewmodel: 'a', playermodel: 'b', shootSound: 'c' }).includes('WeaponData'), 'generateWeaponScript emits WeaponData');
  ok(generateCloseCaptionsTxt('english', [{ token: 'T.1', text: 'Hello', color: '#ff0000' }]).includes('<clr:255,0,0>Hello'), 'generateCloseCaptionsTxt formats color tag');

  // 9) Generators: curved arch, spiral stairs, radial array, spline road, heightmap, procedural sealed level, drop, scatter
  ok(curvedArchParts([0, 96, 0], [256, 192, 24], 6, 24, 'x').length === 6, 'curvedArchParts builds 6 segments');
  ok(spiralStairsParts([0, 0, 0], 144, 32, 192, 12).length === 12, 'spiralStairsParts builds 12 steps');
  ok(radialArray([{ id: 'r1', pos: [100, 0, 0], size: [16, 16, 16], material: 'DEV/GRAYGRID', shape: 'box' }], [], [0, 0, 0], 4).brushes.length === 3, 'radialArray creates count-1 clones');
  ok(splineRoadDisplacements([[0, 0, 0], [256, 0, 0], [512, 0, 128]], 192, 2).length === 2, 'splineRoadDisplacements builds road tiles with blend alpha');
  const hmGray = new Uint8Array(9 * 9).fill(128);
  const hmTiles = heightmapToDisplacements(9, 9, hmGray, [-512, 0, -512], [512, 128, 512], 2, 2, 2);
  ok(hmTiles.length === 4 && hmTiles[0].disp?.heights[4] === hmTiles[1].disp?.heights[0], 'heightmapToDisplacements stitches neighbor tile edges seamlessly');
  const proc = generateProceduralMap('bunker', 7, 4);
  const procErrs = checkScene(proc).filter((i) => i.level === 'error');
  ok(proc.brushes.length >= 24 && procErrs.length === 0, `generateProceduralMap passes checkScene with 0 errors/leaks (${procErrs.map((e) => e.text).join('; ')})`);
  const dropped = dropPointToSurface([0, 100, 0], 0, proc);
  ok(near(dropped[1], 0, 1), `dropPointToSurface lands entity flush on floor (y=${dropped[1]})`);
  ok(scatterPropsOnBrushes(hmTiles, 'models/props_c17/oildrum001.mdl', 6, 32, 5).length === 6, 'scatterPropsOnBrushes places non-overlapping props');

  // 10) Branching HL2 dialog via game_ui
  const brDlg = defaultModGui('Dlg').dialogs[0];
  brDlg.choices = [{ label: 'Yes', target: 'r_yes' }, { label: 'No', target: 'r_no' }];
  const brEnts = buildDialogEntities(brDlg, [0, 0, 0], { preset: 'hl2', ...GUI_THEME_PRESETS.hl2 });
  ok(brEnts.length === 3 && brEnts[0].classname === 'game_text' && brEnts[1].classname === 'game_ui' && brEnts[2].classname === 'logic_relay', 'buildDialogEntities emits game_text + game_ui + logic_relay when choices exist');

  // 11) SrcText v2 round-trip (layer, uvScale, face, terrain heights/alphas, note, pipe, repeat)
  const v2Txt = [
    'brush 0 0 0 64 64 16 CONCRETE/CONCRETEWALL001A layer=Walls uvScale=0.5 lm=8 face="0:BRICK/BRICKWALL003A"',
    'repeat count=3 dx=64 dy=0 dz=0',
    'pipe 0 0 64 128 0 64 radius=12 sides=8',
    'note 32 32 96 "Fix light" author=Alex color=#00ff00',
    'terrain 0 0 -16 128 128 0 preset=hills amp=32 power=2'
  ].join('\n');
  const v2Res = parseTextMap(v2Txt);
  ok(v2Res.errors.length === 0 && v2Res.brushes.length === 5 && v2Res.meta?.notes?.length === 1, `SrcText v2 parses repeat, pipe, note, terrain (${v2Res.errors.join('; ')})`);
  ok(v2Res.brushes[0].layer === 'Walls' && v2Res.brushes[0].faceMats?.[0] === 'BRICK/BRICKWALL003A' && v2Res.brushes[0].lightmap === 8, 'SrcText v2 parses layer, face, lm');
  const v2Ser = serializeTextMap(v2Res.brushes.filter((b) => !b.polys), v2Res.entities, v2Res.meta);
  const v2Back = parseTextMap(v2Ser);
  ok(v2Back.errors.length === 0 && v2Back.brushes.some((b) => !!b.disp) && v2Back.meta?.notes?.length === 1, 'SrcText v2 round-trips terrain and sticky notes');

  const archRep = parseTextMap('arch -128 -16 0 128 16 192 pillar=32 bevel=32 layer=Detail CONCRETE/CONCRETEWALL001A\nrepeat count=3 dy=128');
  const archGroups = new Set(archRep.brushes.map((b) => b.group).filter(Boolean));
  ok(archRep.errors.length === 0 && archRep.brushes.length === 15 && archGroups.size === 3 && archRep.brushes.every((b) => b.layer === 'Detail'), `SrcText v2 repeats arch with distinct groups and layer (${archRep.brushes.length} brushes, ${archGroups.size} groups)`);

  const pipeLayer = parseTextMap('pipe 0 0 64 128 0 64 radius=12 sides=8 layer=Pipes');
  ok(pipeLayer.errors.length === 0 && pipeLayer.brushes.length === 1 && pipeLayer.brushes[0].layer === 'Pipes', 'SrcText v2 pipe preserves layer=Pipes');

  // 12) Local MCP JSON-RPC handler
  const mcpInit = await handleMcpRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, async () => ({}));
  const mcpList = await handleMcpRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, async () => ({}));
  const mcpCall = await handleMcpRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_map_summary', arguments: {} } }, async (t) => ({ tool: t, brushes: 5 }));
  ok((mcpInit?.result as { serverInfo?: { version?: string } })?.serverInfo?.version === '1.0.0', 'handleMcpRpc initialize returns v1.0.0');
  ok(((mcpList?.result as { tools?: unknown[] })?.tools?.length ?? 0) === 10, 'handleMcpRpc tools/list returns all 10 tools');
  ok(((mcpCall?.result as { content?: { text?: string }[] })?.content?.[0]?.text ?? '').includes('"brushes": 5'), 'handleMcpRpc tools/call dispatches cleanly');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
