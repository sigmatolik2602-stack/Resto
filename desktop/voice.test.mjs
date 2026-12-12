import assert from 'node:assert/strict';
import test from 'node:test';
import { openStore } from './store.mjs';
import { answerVoice, endVoice, inbox, startVoice, voiceStatus } from './voice.mjs';

test('voice signaling isolates staff, handles a single answer, and clears SDP after hangup or revocation',()=>{
  const db=openStore(':memory:');
  try {
    db.exec(`INSERT INTO staff(id,name,phone,role,available) VALUES (1,'A','','waiter',1),(2,'B','','waiter',1);
      INSERT INTO mobile_devices(id,staff_id,role,token_hash) VALUES
      ('a','1','waiter','a-hash'),('other-a','1','waiter','a2-hash'),('b','2','waiter','b-hash');`);
    const a={id:'a',staff_id:'1'};
    const otherA={id:'other-a',staff_id:'1'};
    const b={id:'b',staff_id:'2'};
    const description='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
    assert.throws(()=>startVoice(db,1,description+'m=video 9 UDP/TLS/RTP/SAVPF 96\r\n'));
    const first=startVoice(db,1,description);
    assert.equal(first.state,'ringing');
    assert.equal(inbox(db,b),null);
    assert.equal(inbox(db,a).offer,description);
    assert.throws(()=>answerVoice(db,b,first.id,description));
    answerVoice(db,a,first.id,description);
    assert.equal(inbox(db,otherA),null);
    assert.throws(()=>answerVoice(db,otherA,first.id,description));
    assert.equal(endVoice(db,first.id,otherA),false);
    assert.equal(voiceStatus(db,first.id).answer,description);
    assert.equal(endVoice(db,first.id),true);
    assert.equal(voiceStatus(db,first.id).answer,null);
    const next=startVoice(db,1,description);
    answerVoice(db,a,next.id,description);
    db.exec("UPDATE mobile_devices SET revoked_at='2026-01-01' WHERE id='a'");
    assert.equal(voiceStatus(db,next.id).state,'ended');
    assert.equal(inbox(db,otherA),null);
  } finally { db.close(); }
});
