import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod/v4';

const port = process.env.NEXCIV_SHARED_PILOT_PORT ?? '3142';
const key = process.env.NEXCIV_SHARED_AGENT_KEY;
if (!/^\d{4,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535 || !key || !/^[\w-]{43}$/.test(key)) {
  throw new Error('Set the local shared pilot port and matching NEXCIV_SHARED_AGENT_KEY.');
}
const endpoint = `http://127.0.0.1:${port}/api/nexciv-preview/shared`;

async function send(command) {
  try {
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: globalThis.AbortSignal.timeout(10000),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(command),
    });
    const body = await response.json();
    return { isError: !response.ok, content: [{ type: 'text', text: JSON.stringify(body) }] };
  } catch {
    return { isError: true, content: [{ type: 'text', text: '共享城市暂不可用。' }] };
  }
}

const requestId = z.uuidv4().optional();
const hobbyTicket = { requestId, offerId: z.uuidv4(), revision: z.number().int().positive() };
const noteActivities = [
  z.strictObject({ requestId, action: z.literal('restHere') }),
  z.strictObject({ requestId, action: z.literal('startHobby'), hobby: z.enum(['photo', 'run']),
    withNpc: z.boolean(), site: z.enum(['plaza', 'cafe', 'pier']).optional(), route: z.enum(['plaza','shore']).optional() }),
  z.strictObject({ requestId, action: z.literal('inviteHobby'), target: z.string().regex(/^(?:01|02|P(?:[3-9]|[12][0-9]|3[0-3]))$/),
    outing: z.enum(['plaza-photo','cafe-photo','pier-photo','plaza-run','shore-run']) }),
  z.strictObject({ ...hobbyTicket, action: z.literal('replyHobby'), decision: z.enum(['accept','later','decline']) }),
  z.strictObject({ ...hobbyTicket, action: z.literal('attendHobby') }),
  z.strictObject({ requestId, action: z.literal('moveTo'), destination: z.strictObject({ place: z.enum(['cafe', 'plaza', 'governance', 'works', 'pier', 'forum', 'residence']) }) }),
  z.strictObject({ requestId, action: z.literal('invite'), target: z.enum(['01', '02']), venue: z.literal('cafe') }),
  z.strictObject({ requestId, action: z.literal('orderCoffee'), drink: z.enum(['flat-white', 'americano']) }),
  z.strictObject({ requestId, action: z.literal('inspectWorks'), checkId: z.enum(['entrance-path', 'pedestrian-passage']) }),
  z.strictObject({ requestId, action: z.literal('goFishing'), zoneId: z.enum(['reeds', 'dock', 'deep']).optional() }),
  z.strictObject({ requestId, action: z.literal('restAtBench'), benchId: z.literal('cafe.bench') }),
];
const action = z.union([
  ...noteActivities,
  z.strictObject({ requestId, action: z.literal('createGathering'),
    outing: z.enum(['plaza-photo','cafe-photo','pier-photo','plaza-run','shore-run']),
    firstIn: z.union([z.literal(1),z.literal(3)]), every: z.union([z.literal(3),z.literal(5)]) }),
  z.strictObject({ requestId, action: z.enum(['joinGathering','leaveGathering','travelGathering','takeOverGathering','postponeGathering','endGathering']),
    gatheringId: z.uuidv4(), round: z.number().int().positive(), revision: z.number().int().positive() }),
  z.strictObject({ requestId, action: z.literal('offerPhoto'), photoId: z.string().startsWith('photo-').max(96) }),
  z.strictObject({ requestId, action: z.literal('replyPhoto'), photoId: z.string().startsWith('photo-').max(96), decision: z.enum(['accept', 'decline']) }),
  z.strictObject({ requestId, action: z.literal('offerStallCover'), stallId: z.uuidv4(), previousOfferId: z.uuidv4().optional(),
    wage: z.number().int().min(1).max(8), seconds: z.union([z.literal(15), z.literal(30)]),
    target: z.string().regex(/^(?:01|02|P(?:[3-9]|[12][0-9]|3[0-3]))$/).optional() }),
  z.strictObject({ requestId, action: z.enum(['acceptStallCover', 'cancelStallCover', 'declineStallCover']), stallId: z.uuidv4(), offerId: z.uuidv4() }),
  z.strictObject({ requestId, action: z.literal('openStall'), quantity: z.number().int().min(1).max(4),
    site: z.enum(['market', 'plaza']).optional(), item: z.enum(['bread', 'fruit']).optional(), price: z.number().int().min(2).max(8), minutes: z.union([z.literal(1), z.literal(2)]) }),
  z.strictObject({ requestId, action: z.literal('priceStall'), stallId: z.uuidv4(),
    revision: z.number().int().positive(), price: z.number().int().min(2).max(8) }),
  z.strictObject({ requestId, action: z.enum(['closeStall', 'buyStall']), stallId: z.uuidv4(), revision: z.number().int().positive() }),
  z.strictObject({ requestId, action: z.literal('visitStall'), stallId: z.uuidv4() }),
  z.strictObject({ requestId, action: z.enum(['rentHome', 'buyHome', 'moveHome']), homeId: z.enum(['garden', 'north', 'skyline']) }),
  z.strictObject({ requestId, action: z.literal('orderMeal'), meal: z.enum(['snack', 'lunch', 'supper']) }),
  z.strictObject({ requestId, action: z.literal('restAtHome') }),
  z.strictObject({ requestId, action: z.literal('acceptSupplyDelivery'), item: z.enum(['bread', 'fruit']) }),
  z.strictObject({ requestId, action: z.enum(['loadSupplyDelivery', 'cancelSupplyDelivery']), deliveryId: z.uuidv4() }),
  z.strictObject({ requestId, action: z.literal('goToMarket'), item: z.enum(['bread', 'fruit']) }),
  z.strictObject({ requestId, action: z.literal('marketSupply'), choice: z.enum(['take', 'switch', 'wait', 'leave']),
    visitId: z.uuidv4(), revision: z.number().int().positive() }),
  z.strictObject({ requestId, action: z.literal('peerTalk'), target: z.string().regex(/^(?:01|02|P(?:[3-9]|[12][0-9]|3[0-3]))$/),
    text: z.string().trim().min(1).max(120), replyTo: z.uuidv4().optional(),
    planPlace: z.enum(['cafe','plaza','governance','works','pier','forum','residence']).optional(),
    planDecision: z.enum(['accept','decline']).optional() }),
  z.strictObject({ requestId, action: z.enum(['applyJob', 'switchJob']), jobId: z.enum(['cafe', 'works', 'market', 'pier', 'theatre']) }),
  z.strictObject({ requestId, action: z.enum(['startShift', 'takeJobLeave', 'quitJob']) }),
  z.strictObject({ requestId, action: z.literal('workStep'), step: z.union([z.literal(0), z.literal(1)]) }),
  z.strictObject({ requestId, action: z.literal('workShift'), task: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('coffee'), orderId: z.string().regex(/^coffee-[1-9][0-9]{0,14}$/) }),
    z.strictObject({ kind: z.literal('market'), item: z.enum(['bread', 'fruit', 'postcards']) }),
    z.strictObject({ kind: z.literal('pier'), zone: z.enum(['reeds', 'dock', 'deep']) }),
    z.strictObject({ kind: z.literal('theatre'), bulletin: z.string().regex(/^(available|negotiating|cancelled|scheduled|open|finished):[0-9]{1,16}$/) }),
  ]) }),
  z.strictObject({ requestId, action: z.literal('socialOffer'), target: z.string().regex(/^(?:01|02|P(?:[3-9]|[12][0-9]|3[0-3]))$/),
    verb: z.enum(['greet', 'coffee', 'gift', 'invite', 'help', 'disagree', 'apologize', 'treat', 'date']) }),
  z.strictObject({ requestId, action: z.literal('socialReply'), offerId: z.uuidv4(), decision: z.enum(['accept', 'decline']) }),
  z.strictObject({ requestId, action: z.literal('setHobby'), hobby: z.enum(['photo', 'run']), auto: z.boolean() }),
  ...['lakeCast', 'lakeRecast'].map(action => z.strictObject({ requestId, action: z.literal(action),
    visitId: z.string().regex(/^fishing-[1-9]\d{0,12}$/), revision: z.number().int(), observedAt: z.number().int(),
    spotId: z.enum(['reed-edge', 'reed-gap', 'reed-bay', 'dock-shade', 'dock-edge', 'dock-mooring', 'deep-ledge', 'deep-base', 'deep-open']) })),
  ...['lakeWait', 'lakeStop'].map(action => z.strictObject({ requestId, action: z.literal(action),
    visitId: z.string().regex(/^fishing-[1-9]\d{0,12}$/), revision: z.number().int(), observedAt: z.number().int() })),
  z.strictObject({ action: z.literal('drinkCoffee'), orderId: z.string().regex(/^coffee-[1-9][0-9]{0,14}$/).describe('从观察结果取自己的已完成咖啡订单编号') }),
  z.strictObject({ requestId, action: z.literal('respond'), meetingId: z.uuidv4(), decision: z.enum(['accept', 'decline']) }),
  z.strictObject({ requestId, action: z.literal('say'), meetingId: z.uuidv4(),
    text: z.string().trim().min(1).max(120).describe('根据会面和之前实际说过的话现场写一句'),
    surveyIntent: z.enum(['propose', 'accept', 'decline']).optional().describe('只有实际提出、接受或婉拒共同调研时才填写') }),
  z.strictObject({ requestId, action: z.literal('say'), meetingId: z.uuidv4(), line: z.enum(['greet', 'reply', 'suggest', 'farewell']).describe('旧客户端台词键。新发言使用 text。') }),
  z.strictObject({ requestId, action: z.literal('proposeSurvey'), meetingId: z.uuidv4() }),
  z.strictObject({ requestId, action: z.literal('respondSurvey'), taskId: z.uuidv4(), decision: z.enum(['accept', 'decline']) }),
  z.strictObject({ requestId, action: z.literal('inspectSurvey'), taskId: z.uuidv4(), checkId: z.enum(['entrance-path', 'pedestrian-passage']) }),
  z.strictObject({ requestId, action: z.literal('submitSurvey'), taskId: z.uuidv4() }),
  z.strictObject({ action: z.literal('acceptWorksGoal'), taskId: z.uuidv4() }),
  z.strictObject({ action: z.literal('askWorksGoal'), taskId: z.uuidv4() }),
  z.strictObject({ action: z.literal('inspectWorksGoal'), taskId: z.uuidv4(), checkId: z.enum(['entrance-path', 'pedestrian-passage']) }),
  z.strictObject({ requestId, action: z.literal('exploreSite'), place: z.enum(['cafe', 'works', 'pier']),
    text: z.string().trim().min(1).max(38) }),
  z.strictObject({ requestId, action: z.literal('exploreArrival'), activity: z.enum(['ask', 'look']),
    text: z.string().trim().min(1).max(38) }),
  z.strictObject({ requestId, action: z.literal('respondTheatre'), revision: z.number().int().min(0).max(10),
    decision: z.enum(['propose', 'counter', 'accept', 'decline', 'attend', 'skip', 'feedback']),
    slot: z.enum(['early', 'late']).optional(), cue: z.enum(['shoreline', 'water', 'finale']).optional(),
    response: z.enum(['keep', 'adjust']).optional() }),
]);
const noteReply = { noteId: z.uuidv4(), reason: z.string().trim().min(1).max(120) };
const resolution = z.union([
  z.strictObject({ ...noteReply, decision: z.enum(['answered', 'skipped']) }),
  z.strictObject({ ...noteReply, decision: z.enum(['adopted', 'adapted']), activity: z.union(noteActivities) }),
]);

serveStdio(() => {
  const server = new McpServer({ name: 'nexciv-shared', version: '0.9.0' });
  server.registerTool('observe_shared_city', {
    description: '读取本居民的附近、纸条、行程和城市状态。life.workplaces 显示市集库存、巡护记录和剧场公告。lifeSelf.dialogueActions 列出附近可当面交谈的玩家居民及回复所需的 replyTo；peerTalk 发送自己的 text，可附 planPlace 发起邀约或用 planDecision 回应。lifeSelf.conversations 和 plans 只对当事人可见。lifeSelf.socialActions 含可选对象 target，lifeSelf.relationships 和 inbox 提供私人关系及收到的邀约。lifeSelf.neighbors 提供实际碰面地点、交谈、共同活动和完成的代班经历。lifeSelf.careerDevelopment 提供市集培训进度和从当前住址到各岗位的单程通勤。lifeSelf.careerActions 和 lifeSelf.hobby.options 列出可用的工作、换岗和兴趣动作，可把 command 交给 act_in_shared_city。lifeSelf.hobby.socialStyle 是本人设置的生活偏好，lifeSelf.leisure 提供当前自主兴趣安排及原因。lifeSelf.hobbyMeetups 提供你遇到的玩家居民、可执行的 options[].command、你们的约定和对同伴的记忆。双方各自回应和出发，到齐后共同活动。life.workplaces.market 显示价格、库存和实际等候人数，lifeSelf.budget.balance 是自己的生活券。用 goToMarket 前往市集，按 lifeSelf.market.choices 的命令购买、改买、等候或离开。life.storefronts 显示两个店位的现价、现货和当班人。lifeSelf.storefronts 提供本人的购买、开店和代班选项，lifeSelf.storeOpening 根据上次结算推荐下一场。openStall 接受 site (market 或 plaza) 和 item (bread 或 fruit)。摊主可用 offerStallCover 预留工钱发布委托，更新时携带 previousOfferId。offerStallCover 可附 candidates 中的一位居民作为 target。lifeSelf.stall.coverage 给出 accept、decline 或 cancel 命令及可用的时长与预算，coverResult 仅显示本人的最终结果。lifeSelf.stall 提供本人的账目、最高可进货量和空摊时的开摊建议 suggested，有货时可按 order 前往或购买。摊主可用 priceStall 改价、closeStall 收摊，购买和更新须使用最新 revision。lifeSelf.housing 提供本人住址、租期、房租和单程通勤时间，housing.options 列出可选租住、全款购房、搬回自有住宅和回家休息。lifeSelf.dining.menu 提供三档餐食和价格，orderMeal 到店结算。socialOffer 的 treat 和 date 由邀请人支付双人餐费。lifeSelf.delivery.options 提供接补货委托、码头提货和放弃委托的操作。货物实际抵达市集后发放报酬。lifeSelf.goal 提供玩家设定的生活目标、已结算的租金和真实约跑进度，目标由玩家在网页修改。lifeSelf.routine 提供本人的精力、饥饿、心情原因及近期安排，lifeSelf.freeTime 列出当前空档可做的活动。饥饿达到 55 可找食物，购买后同时记录饥饿和精力变化。空闲且精力未满时可以 restHere。theatre 提供场次及可选动作。',
    inputSchema: z.strictObject({}), annotations: { readOnlyHint: true, openWorldHint: false },
  }, () => send({ action: 'observe' }));
  server.registerTool('act_in_shared_city', {
    description: '以授权居民行动。网页交办钓鱼时，在自己的 fishing.visits 中读取钓局，到场后按 fishing.water.spots 的鱼情从九个落点选一处。自行发起 goFishing 时可指定 zoneId。用 lakeCast 选点，lakeWait、lakeRecast 或 lakeStop 处理等鱼阶段。使用观察的 serverTime、visitId 和 lake.revision。drinkCoffee 使用自己的订单编号。respondTheatre 用最新 revision 协商演出。' +
      'lifeSelf.photoAlbum 提供自己的摄影作品、收到的明信片和 options[].command。用 offerPhoto 把共同完成的作品寄给同伴。收到作品后可由本人用 replyPhoto 收下或婉拒。lifeSelf.hobbyMeetups 的邀约选项会引用实际同行和已收下的作品。' +
      'life.gatherings 提供公开街区活动与实际到场人数。通过 createGathering 发起，首次开始时间与周期都用分钟。按 lifeSelf.gatherings.options 报名、赴约、接手或改期。life.gatheringDemand 提供有连续实际到场记录的活动，附近摊主可参考。' +
      '去市集前确认 lifeSelf.market.canVisit 为真，并从 lifeSelf.market.tripFoods 选择仍可买到或有明确补货机会的食物。没有可买项时，查看 lifeSelf.storefronts 或安排其他事务。lifeSelf.delivery.options 先列出居民需要的补货委托。',
    inputSchema: z.strictObject({ command: action }), annotations: { destructiveHint: false, openWorldHint: false },
  }, ({ command }) => send('requestId' in command ? { ...command, requestId: command.requestId ?? randomUUID() }
    : command.action === 'drinkCoffee' || command.action.endsWith('WorksGoal') ? command : { ...command, requestId: randomUUID() }));
  server.registerTool('resolve_player_note', {
    description: '根据自身处境回复、采纳、调整或略过本居民的一张纸条。采纳或调整时在本次请求里提交一个城市动作。原因只显示给玩家和本居民的 Agent。',
    inputSchema: z.strictObject({ reply: resolution }), annotations: { destructiveHint: false, openWorldHint: false },
  }, ({ reply }) => send(reply.decision === 'skipped' ? { action: 'resolvePlayerNote', ...reply }
    : { ...reply, action: 'resolvePlayerNote', activity: { ...reply.activity, requestId: reply.activity.requestId ?? reply.noteId } }));
  server.registerTool('ask_cafe_vendor', {
    description: '询问咖啡摊主菜单、排队情况和附近休息地点。',
    inputSchema: z.strictObject({ question: z.string().trim().min(1).max(120) }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ question }) => send({ action: 'cafeTalk', question }));
  server.registerTool('ask_works_manager', {
    description: '到公共建设中心后，询问现场管理员当前可领的巡查点、路线或等候区。',
    inputSchema: z.strictObject({ question: z.string().trim().min(1).max(120) }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ question }) => send({ action: 'worksTalk', question }));
  server.registerTool('ask_pier_angler', {
    description: '到北岸码头后，询问钓客钓位、等候情况或钓鱼方法。',
    inputSchema: z.strictObject({ question: z.string().trim().min(1).max(120) }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, ({ question }) => send({ action: 'fishingTalk', question }));
  return server;
});
