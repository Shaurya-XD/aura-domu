import test from 'node:test';
import assert from 'node:assert/strict';
import {cardWith, loadCard} from './harness.mjs';
import {makeHass} from './fixtures.mjs';

const connection = {
  name:'Riverside < Central',
  departure:['sensor.departure','sensor.later'],
  delay:'sensor.delay',
  leave_at:'sensor.leave',
  travel_time:'sensor.travel',
  changes:'sensor.changes',
  disruption:'binary_sensor.disruption',
};

function fixture() {
  const hass = makeHass({language:'en',entities:[
    {id:'sensor.departure',state:'20:13'},
    {id:'sensor.later',state:'20:27'},
    {id:'sensor.delay',state:'14',attrs:{unit_of_measurement:'min'}},
    {id:'sensor.leave',state:'20:06'},
    {id:'sensor.travel',state:'31',attrs:{unit_of_measurement:'min'}},
    {id:'sensor.changes',state:'0'},
    {id:'binary_sensor.disruption',state:'on'},
  ]});
  const card = cardWith(hass,{public_transport:[connection]});
  card.setHTML = (selector,html)=>{ card.signatures[selector] = html; };
  return card;
}

function render(card) {
  card.renderTransport();
  return card.signatures['#transport-body'];
}

function changeState(card,id,state) {
  const hass = card._hass;
  card.hass = {...hass,states:{...hass.states,[id]:{...hass.states[id],state}}};
}

test('Public transport is optional and participates in the existing tab visibility and routing', () => {
  const {AuraDomu,location,run} = loadCard(), card = new AuraDomu();
  card._hass = makeHass({language:'en'});
  card.applyLang();
  card.config = {};
  run("window.history = {pushState:(_state,_title,hash)=>{ location.hash = hash; }}");
  card.render = card.scrollToCard = () => {};
  assert.equal(card.tabVisible('transport'),false);
  assert.ok(!card.tabOrder().includes('transport'));
  card.config = {public_transport:[null,{name:'Incomplete',departure:[null,'bad','sensor.valid#attribute']}]};
  assert.equal(card.tabVisible('transport'),false);
  card.config.public_transport = [{departure:'sensor.missing'}];
  assert.equal(card.tabVisible('transport'),true);
  assert.ok(card.tabOrder().includes('transport'));
  assert.equal(card.tabLabel('transport'),'Public transport');
  card.navigate('transport');
  assert.equal(card.ui.page,'transport');
  assert.equal(location.hash,'#transport');
  card.config.hidden_tabs = ['transport'];
  assert.equal(card.tabVisible('transport'),false);
  card.config.hidden_tabs = [];
  card.config.public_transport_enabled = false;
  assert.equal(card.tabVisible('transport'),false);
});

test('Public transport renders mapped departures, units and optional readings for multiple connections', () => {
  const card = fixture();
  assert.equal((render(card).match(/class="tile transport-card"/g) || []).length,1);
  card.config.public_transport.push({name:'Airport',departure:['sensor.missing','sensor.later']});
  const html = render(card);
  assert.equal((html.match(/class="tile transport-card"/g) || []).length,2);
  assert.match(html,/Riverside &lt; Central/);
  assert.match(html,/class="value">20:13<\/strong>\s*<small>20:27/);
  assert.match(html,/class="state-chip hot">\+14 min/);
  assert.match(html,/Leave at · 20:06/);
  assert.match(html,/Travel time · 31 min/);
  assert.match(html,/Changes · 0/);
  assert.match(html,/Airport[\s\S]*class="value">20:27/);
});

test('Public transport reads updated states, omits zero and unavailable readings, and keeps negative delays', () => {
  const card = fixture();
  const model = card.getModel();
  changeState(card,'sensor.delay','-3');
  assert.equal(card.getModel(),model);
  assert.match(render(card),/class="state-chip">-3 min/);
  for (const state of ['0','unknown','unavailable',' ']) {
    changeState(card,'sensor.delay',state);
    assert.doesNotMatch(render(card),/class="state-chip(?: hot)?">[+-]?\d+ min/);
  }
  changeState(card,'sensor.travel','unknown');
  changeState(card,'sensor.departure','unavailable');
  changeState(card,'sensor.later','20:31');
  assert.doesNotMatch(render(card),/Travel time|20:13/);
  assert.match(render(card),/class="value">20:31/);
});

test('Public transport displays the earliest timestamp first even when it is mapped second', () => {
  const card = fixture();
  card._hass.config.time_zone = 'UTC';
  changeState(card,'sensor.departure','2099-12-13T20:13:00Z');
  changeState(card,'sensor.later','2099-12-13T19:58:00Z');
  assert.match(render(card),/class="value">[^<]*19:58<\/strong>\s*<small>[^<]*20:13/);
});

test('Public transport warnings require explicit on, and Home notices respect the account preference', () => {
  const card = fixture(), transportNotices = ()=>card.noticeList(card.getModel().rows).filter(n=>n.kind === 'transport');
  assert.match(render(card),/class="state-chip hot">[\s\S]*Service disruption/);
  assert.equal(transportNotices()[0].go,'transport');
  assert.equal(transportNotices()[0].sev,'warn');
  for (const state of ['off','unknown','unavailable','normal']) {
    changeState(card,'binary_sensor.disruption',state);
    assert.doesNotMatch(render(card),/Service disruption/);
    assert.equal(transportNotices().length,0);
  }
  changeState(card,'binary_sensor.disruption','on');
  card.setPrefs(q=>{ q.ui.notice_transport = false; });
  clearTimeout(card.prefsTimer);
  assert.match(render(card),/Service disruption/);
  assert.equal(transportNotices().length,0);
});

test('Public transport picker options persist through the existing account save and leave legacy tile chips intact', async () => {
  const {AuraDomu,storage} = loadCard();
  const hass = fixture()._hass;
  const legacy = {chip:{e:'sensor.delay',zero:true},add:['sensor.departure']};
  let remote = {v:1,entities:{'sensor.departure':{chips:[legacy.chip]}},ui:{tab_tiles:{home:{add:legacy.add}}}};
  hass.callWS = async msg => {
    if (msg.type === 'frontend/get_user_data') return {value:remote};
    assert.equal(msg.type,'frontend/set_user_data');
    remote = msg.value;
  };
  const card = new AuraDomu();
  card._hass = hass;
  card.editTransport(list=>{ list.push({name:'Airport'}); });
  assert.ok(card.pickOptions('transport','0:departure').options.some(([id])=>id === 'sensor.departure'));
  card.pickOptions('transport','0:departure').save(['sensor.departure','sensor.departure']);
  card.pickOptions('transport','0:delay').save('sensor.delay');
  await card.savePrefs();
  const reload = new AuraDomu();
  reload._hass = hass;
  assert.ok(storage.size > 0);
  assert.equal(reload.transportConnections()[0].name,'Airport');
  assert.deepEqual([...remote.ui.public_transport[0].departure],['sensor.departure']);
  assert.equal(remote.ui.public_transport[0].delay,'sensor.delay');
  assert.equal(remote.entities['sensor.departure'].chips[0].e,legacy.chip.e);
  assert.deepEqual([...remote.ui.tab_tiles.home.add],legacy.add);
  reload.editTransport(list=>{ list.pop(); });
  await reload.savePrefs();
  assert.equal(remote.ui.public_transport.length,0);
});
