import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, calculationKey, crownInputs, fields, inactive, modelReview, validate }
  from '../src/features/cases/prescription.ts';

test('26 号牙仅将牙冠厚度传给内核，保留负邻间距与双层间隙', () => {
  const c = crownInputs(defaults);
  assert.deepEqual(c.profile, [.02, .2, .2, 60, -.04, .34]);
  assert.equal(c.cementGap, .06);
  assert.equal(c.sealWidth, 1);
  assert.equal(c.minWall, .5);
  assert.equal(c.minOcclusal, .5);
  assert.equal(c.block, true);
  assert.deepEqual(c.groove, {width:.5, gingival:.5, top:.5});
  assert.equal(c.burRadius, null);
  assert.equal(fields.filter(f => f.modelOnly).length, 6);
  assert.equal(calculationKey({...defaults, wall:'3.50'}), calculationKey(defaults));
});

test('工艺、开沟及倒凹选项按实际启用状态决定重算', () => {
  const milling = {...defaults, process:'切削'};
  const disabled = {...defaults, groove:'否', width:'', top:'', gingival:'', bur:''};
  assert.equal(validate(disabled), '');
  assert.equal(calculationKey(disabled), calculationKey({...defaults, groove:'否'}));
  assert.equal(crownInputs(disabled).groove, null);
  assert.equal(crownInputs(milling).burRadius, .55);
  assert.equal(validate({...milling, bur:''}), '请填写车针半径');
  assert.match(validate({...defaults, process:'无效'}), /加工方式/);
  assert.match(validate({...defaults, top:'0', gingival:'0'}), /开沟/);
  for (const f of fields.filter(f => !f.modelOnly)) {
    assert(!inactive(milling, f.key));
    const value = f.options?.find(s => s !== milling[f.key]) ?? String(f.range[1]);
    assert.notEqual(calculationKey({...milling, [f.key]:value}), calculationKey(milling), f.label);
  }
});

test('配套牙模只计同颌与所选区域，缺少可靠分片时提示复核', () => {
  const teeth = [11,21,24,25,26,27,36].map((fdi,i) =>
    ({fdi,component:i,bounds:[i*5,0,0,i*5+5,8,7]}));
  const report = opts => modelReview({...defaults,...opts},26,teeth[4],teeth);
  assert.match(report({}), /6 个牙位分片/);
  assert.match(report({range:'局部'}), /3 个牙位分片.*15.00 × 8.00/);
  assert.match(report({range:'半颌'}), /5 个牙位分片/);
  assert.match(report({wall:'5'}), /双侧壁厚/);
  assert.doesNotMatch(report({model:'实心',wall:'5'}), /壁厚/);
  assert.match(modelReview(defaults,26,teeth[0],teeth), /范围待复核/);
});
