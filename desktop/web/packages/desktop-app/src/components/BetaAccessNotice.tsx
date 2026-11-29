/**
 * Beta 未开通提示面板（2026-10-28 用户口径）。
 *
 * 背景：未获批用户此前能看到「看起来可用」的助手界面（启用页全绿、悬浮球在屏），
 * 产生已开通错觉。本组件在授权态未通过时**整体替换**助手域正文，并按服务端申请状态
 * 给出区分话术（对应入口守卫的纵深防御层——守卫重定向之外，页面自身也不再呈现可用形态）：
 * - 未申请（none）→ 引导提交申请；
 * - 审核中（pending）→ 明示审核未完成、暂不可用；
 * - 未通过（rejected）/ 已撤销（revoked）→ 明示「申请未通过，请联系开发者」；
 * - 已通过但资格未生效（过期/不覆盖当前端）→ 明示联系开发者。
 *
 * 数据源：`GET /beta/entitlement?platform=windows`（与启动闸/入口守卫同源单一真相）；
 * 查询失败按「未申请」引导（保守——不放行任何能力，只影响话术）。
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldX } from 'lucide-react';
import { colors, spacing, typography, borderRadius } from '@loyshowdown/shared-ui';
import { readEntitlement } from '../lib/entitlementCompat';

function statusBody(status: string): { text: string; showApply: boolean } {
  switch (status) {
    case 'pending':
      return {
        text: '申请已提交，正在审核中；审核通过后这里才能使用，当前功能不可用。',
        showApply: false,
      };
    case 'rejected':
      return { text: '申请未通过，请联系开发者。', showApply: false };
    case 'revoked':
      return { text: '内测资格已被撤销，请联系开发者。', showApply: false };
    case 'approved':
      return {
        text: '资格已通过但当前未生效（可能已过期或不覆盖当前平台），请联系开发者。',
        showApply: false,
      };
    default:
      return {
        text: '悬浮战斗助手为封闭内测功能，你的账号尚未获得内测资格。请先提交申请，审核通过后才能使用。',
        showApply: true,
      };
  }
}

export default function BetaAccessNotice() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<string>('checking');

  useEffect(() => {
    let alive = true;
    readEntitlement()
      .then((ent) => {
        if (alive) setStatus(ent.status || 'none');
      })
      .catch(() => {
        if (alive) setStatus('none');
      });
    return () => {
      alive = false;
    };
  }, []);

  const body = statusBody(status);

  return (
    <div
      data-testid="beta_access_notice"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: spacing.md,
        padding: spacing.xl,
        borderRadius: borderRadius.md,
        border: `1px solid ${colors.error}`,
        background: `${colors.error}0d`,
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: spacing.sm,
          ...typography.body,
          fontWeight: 700,
          color: colors.error,
        }}
      >
        <ShieldX size={20} /> 内测资格未开通
      </span>
      <span style={{ ...typography.bodySmall, color: colors.text, lineHeight: 1.7 }}>
        {status === 'checking' ? '正在核对内测申请状态…' : body.text}
      </span>
      {status !== 'checking' && (
        <div style={{ display: 'flex', gap: spacing.sm, flexWrap: 'wrap' }}>
          <button
            data-testid="beta_access_goto_apply"
            onClick={() => navigate('/beta')}
            style={{
              alignSelf: 'flex-start',
              padding: '8px 18px',
              borderRadius: borderRadius.round,
              border: 'none',
              background: colors.primary,
              color: colors.onPrimary,
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {body.showApply ? '前往申请' : '查看申请状态'}
          </button>
          {(status === 'rejected' || status === 'revoked' || status === 'approved') && (
            <span style={{ ...typography.caption, color: colors.textSecondary, alignSelf: 'center' }}>
              也可在本页提交重新申请；是否通过以管理员审核为准。
            </span>
          )}
        </div>
      )}
    </div>
  );
}
