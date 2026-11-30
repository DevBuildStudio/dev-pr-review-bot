import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getReviewTarget} from '../src/actions';

const env = {GITHUB_REPOSITORY:'DevBuildStudio/dev-pr-review-bot-test',GITHUB_EVENT_NAME:'pull_request_target'};

test('Actions uses the trusted target repository rather than repository names in PR data',()=>{
  assert.deepEqual(getReviewTarget(env,{number:12,repository:{full_name:'attacker/other'}}),{
    owner:'DevBuildStudio',repo:'dev-pr-review-bot-test',number:12,
  });
});

test('manual runs select an existing PR by its number',()=>{
  assert.equal(getReviewTarget({...env,GITHUB_EVENT_NAME:'workflow_dispatch',REVIEW_PR_NUMBER:'7'},{}).number,7);
});

test('rejects untrusted events, malformed repositories and invalid PR numbers',()=>{
  assert.throws(()=>getReviewTarget({...env,GITHUB_EVENT_NAME:'pull_request'},{number:1}),/Only trusted/);
  assert.throws(()=>getReviewTarget({...env,GITHUB_REPOSITORY:'other/repo/extra'},{number:1}),/owner\/repository/);
  for (const number of [undefined,0,-1,1.5,'1',Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>getReviewTarget(env,{number}),/positive integer/);
  }
  assert.throws(()=>getReviewTarget({...env,GITHUB_EVENT_NAME:'workflow_dispatch',REVIEW_PR_NUMBER:''},{}),/positive integer/);
});
