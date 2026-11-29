import sqlite3, uuid
c = sqlite3.connect(r'D:\VScodeWorkspace\loy_showdown\core\data\m2c\battle.db')
# 取一个 player
p = c.execute("SELECT id, account_id FROM players LIMIT 1").fetchone()
print('player:', p)
pid, acc = p
try:
    # grant 序列
    account = c.execute("SELECT account_id FROM players WHERE id=?", (pid,)).fetchone()[0]
    print('account:', account)
    claimed = c.execute("SELECT COALESCE(SUM(amount),0) FROM daily_coin_claims WHERE user_id=? AND claim_date=? AND reason='match_reward'", (account, '2026-08-23')).fetchone()[0]
    print('claimed:', claimed)
    c.execute("INSERT INTO user_coins (user_id, balance) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET balance = balance + ?", (account, 2, 2))
    print('user_coins OK')
    c.execute("INSERT INTO coin_transactions (id, user_id, amount, reason, reference_id, created_at) VALUES (?, ?, ?, 'match_reward', ?, ?)", (str(uuid.uuid4()), account, 2, 'm1', '2026-08-23T00:00:00Z'))
    print('coin_transactions OK')
    c.execute("INSERT INTO daily_coin_claims (user_id, claim_date, reason, amount, created_at) VALUES (?, ?, 'match_reward', ?, ?)", (account, '2026-08-23', 2, '2026-08-23T00:00:00Z'))
    print('daily_coin_claims OK')
    c.commit()
except Exception as e:
    print('FAIL:', e)
    c.rollback()
# 矩阵
try:
    c.execute("INSERT INTO matchup_matrix (season_id, pet_form_uid_a, pet_form_uid_b, encounter_count, a_win_count, b_win_count, computed_at) VALUES (1, 'a_pet0', 'b_pet0', 1, 1, 0, 't')")
    print('matrix INSERT OK')
    c.commit()
except Exception as e:
    print('matrix FAIL:', e)
    c.rollback()
