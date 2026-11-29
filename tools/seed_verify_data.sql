-- 本地验证测试数据灌入脚本（临时，验证后可回滚）
-- 数据：10 条对局（uploaded_matches）+ 3 篇文章（articles）+ 3 条阵容（shared_lineups）
-- 作者复用现有测试账号（e2e_testuser 或 conc 系列）

-- 1. uploaded_matches（season_id='1' 匹配活跃赛季；TeamSpec 格式 {"pets":[{"name":"..."}]}）
INSERT OR REPLACE INTO uploaded_matches
  (battle_uid, account_id, match_type, data_completeness, result, total_turns, season_id, my_team_spec_json, opponent_team_spec_json, created_at, ended_at)
VALUES
  ('verify_b01', '83ef8efc-2110-402e-90f5-e418844e7680', 'manual_record', 'partial', 'win', 8, '1',
   '{"pets":[{"name":"迪莫"},{"name":"烈火战神"},{"name":"冰封喵"}]}',
   '{"pets":[{"name":"圣光独角兽"},{"name":"武极天"}]}', '2026-08-01T10:00:00Z', '2026-08-01T10:30:00Z'),
  ('verify_b02', '83ef8efc-2110-402e-90f5-e418844e7680', 'manual_record', 'partial', 'win', 10, '1',
   '{"pets":[{"name":"迪莫"},{"name":"圣光独角兽"},{"name":"炽羽鸡"}]}',
   '{"pets":[{"name":"武极天"},{"name":"冰封喵"}]}', '2026-08-02T10:00:00Z', '2026-08-02T10:31:00Z'),
  ('verify_b03', '83ef8efc-2110-402e-90f5-e418844e7680', 'manual_record', 'partial', 'loss', 12, '1',
   '{"pets":[{"name":"迪莫"},{"name":"冰封喵"}]}',
   '{"pets":[{"name":"圣光独角兽"},{"name":"炽羽鸡"},{"name":"武极天"}]}', '2026-08-03T10:00:00Z', '2026-08-03T10:32:00Z'),
  ('verify_b04', '2a9e0450-5997-4887-8060-c7efe031fb0e', 'manual_record', 'partial', 'win', 6, '1',
   '{"pets":[{"name":"圣光独角兽"},{"name":"武极天"}]}',
   '{"pets":[{"name":"迪莫"},{"name":"冰封喵"}]}', '2026-08-04T10:00:00Z', '2026-08-04T10:33:00Z'),
  ('verify_b05', '2a9e0450-5997-4887-8060-c7efe031fb0e', 'manual_record', 'partial', 'win', 9, '1',
   '{"pets":[{"name":"圣光独角兽"},{"name":"炽羽鸡"},{"name":"冰封喵"}]}',
   '{"pets":[{"name":"迪莫"},{"name":"武极天"}]}', '2026-08-05T10:00:00Z', '2026-08-05T10:34:00Z'),
  ('verify_b06', '2a9e0450-5997-4887-8060-c7efe031fb0e', 'manual_record', 'partial', 'loss', 7, '1',
   '{"pets":[{"name":"圣光独角兽"},{"name":"迪莫"}]}',
   '{"pets":[{"name":"武极天"},{"name":"冰封喵"},{"name":"炽羽鸡"}]}', '2026-08-06T10:00:00Z', '2026-08-06T10:35:00Z'),
  ('verify_b07', '12387d28-ab3f-4a74-b3e3-16d4aefefc86', 'manual_record', 'partial', 'win', 11, '1',
   '{"pets":[{"name":"武极天"},{"name":"冰封喵"}]}',
   '{"pets":[{"name":"迪莫"},{"name":"圣光独角兽"}]}', '2026-08-07T10:00:00Z', '2026-08-07T10:36:00Z'),
  ('verify_b08', '12387d28-ab3f-4a74-b3e3-16d4aefefc86', 'manual_record', 'partial', 'loss', 5, '1',
   '{"pets":[{"name":"武极天"},{"name":"炽羽鸡"}]}',
   '{"pets":[{"name":"迪莫"},{"name":"冰封喵"}]}', '2026-08-08T10:00:00Z', '2026-08-08T10:37:00Z'),
  ('verify_b09', '12387d28-ab3f-4a74-b3e3-16d4aefefc86', 'manual_record', 'partial', 'win', 13, '1',
   '{"pets":[{"name":"武极天"},{"name":"圣光独角兽"},{"name":"迪莫"}]}',
   '{"pets":[{"name":"冰封喵"},{"name":"炽羽鸡"}]}', '2026-08-09T10:00:00Z', '2026-08-09T10:38:00Z'),
  ('verify_b10', '12387d28-ab3f-4a74-b3e3-16d4aefefc86', 'manual_record', 'partial', 'draw', 9, '1',
   '{"pets":[{"name":"冰封喵"},{"name":"炽羽鸡"}]}',
   '{"pets":[{"name":"迪莫"},{"name":"武极天"}]}', '2026-08-10T10:00:00Z', '2026-08-10T10:39:00Z');

-- 2. articles（3 篇，含富文本 Delta content_json）
INSERT OR REPLACE INTO articles
  (id, author_account_id, title, summary, content_json, category, like_count, view_count, comment_count, is_published, created_at, updated_at)
VALUES
  ('verify_a1', '2a9e0450-5997-4887-8060-c7efe031fb0e', '迪莫主 C 阵容入门攻略',
   '以迪莫为核心的六维分析，适合新手快速上手 PVP。',
   '{"ops":[{"insert":"迪莫主 C 阵容入门"},{"attributes":{"header":1},"insert":"\n"},{"insert":"迪莫作为核心输出，需要配速与冰封喵联动。"},{"insert":"\n"},{"insert":"加点建议"},{"attributes":{"bold":true},"insert":" 物攻+速度"},{"insert":"\n"},{"insert":"优先携带 "},{"insert":"闪避"},{"attributes":{"link":"https://example.com/guide"},"insert":" 技能"},{"insert":"\n"}]}',
   'guide', 12, 320, 5, 1, '2026-08-05T09:00:00Z', '2026-08-05T09:00:00Z'),
  ('verify_a2', '2a9e0450-5997-4887-8060-c7efe031fb0e', '圣光独角兽高分段环境观察',
   '当前赛季圣光独角兽出场率回升，武极天成为新晋 Counter。',
   '{"ops":[{"insert":"环境观察"},{"attributes":{"header":2},"insert":"\n"},{"insert":"圣光独角兽在当前环境中出场率回升。"},{"insert":"\n"},{"insert":"武极天针对能力显著。"},{"attributes":{"strike":true},"insert":" 待验证"},{"insert":"\n"}]}',
   'column', 8, 150, 2, 1, '2026-08-06T09:00:00Z', '2026-08-06T09:00:00Z'),
  ('verify_a3', '83ef8efc-2110-402e-90f5-e418844e7680', '武极天战术拆解',
   '从技能组到配队，全面拆解武极天在对局中的定位。',
   '{"ops":[{"insert":"武极天战术拆解"},{"attributes":{"header":1},"insert":"\n"},{"insert":"武极天定位："},{"insert":"半肉反击"},{"attributes":{"italic":true},"insert":" 型"},{"insert":"\n"},{"insert":"推荐配合炽羽鸡提供续航。"},{"insert":"\n"}]}',
   'guide', 20, 510, 8, 1, '2026-08-07T09:00:00Z', '2026-08-07T09:00:00Z');

-- 3. shared_lineups（3 条，team_snapshot 含 members）
INSERT OR REPLACE INTO shared_lineups
  (id, author_account_id, title, description, team_snapshot_json, resonance_magic_name, version, copy_count, like_count, comment_count, is_active, created_at, updated_at)
VALUES
  ('verify_l1', '2a9e0450-5997-4887-8060-c7efe031fb0e', '迪莫速度线强攻队',
   '迪莫+冰封喵双核，主打先手压制。',
   '{"members":[{"pet_name":"迪莫"},{"pet_name":"冰封喵"},{"pet_name":"炽羽鸡"}]}',
   '疾风之翼', 1, 15, 30, 4, 1, '2026-08-08T09:00:00Z', '2026-08-08T09:00:00Z'),
  ('verify_l2', '83ef8efc-2110-402e-90f5-e418844e7680', '圣光独角兽消耗队',
   '圣光+武极天站场消耗，配合治疗续航。',
   '{"members":[{"pet_name":"圣光独角兽"},{"pet_name":"武极天"},{"pet_name":"冰封喵"}]}',
   '厚土护盾', 1, 8, 18, 2, 1, '2026-08-09T09:00:00Z', '2026-08-09T09:00:00Z'),
  ('verify_l3', '12387d28-ab3f-4a74-b3e3-16d4aefefc86', '武极天半肉反击队',
   '武极天+炽羽鸡双前排，反击流打法。',
   '{"members":[{"pet_name":"武极天"},{"pet_name":"炽羽鸡"},{"pet_name":"迪莫"}]}',
   null, 1, 5, 12, 1, 1, '2026-08-10T09:00:00Z', '2026-08-10T09:00:00Z');
