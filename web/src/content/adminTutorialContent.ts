// Centralized Admin Console Tutorial Copy ("如何使用？")

export interface AdminTutorialSubStep {
  label: string;
  text: string;
}

export interface AdminTutorialStep {
  num: string;
  text: string;
  subSteps?: AdminTutorialSubStep[];
  jumpTab?: 'security' | 'account';
  jumpLabel?: string;
  isReturnHome?: boolean;
}

export interface AdminTutorialConfig {
  modalTitle: string;
  modalSubtitle: string;
  notice: string;
  steps: AdminTutorialStep[];
}

export const ADMIN_TUTORIAL_CONTENT: AdminTutorialConfig = {
  modalTitle: '如何使用？',
  modalSubtitle: '纸条阅览器 · 后台快速配置指南',
  notice: '0.未提到且不清楚的设置建议保持默认！',
  steps: [
    {
      num: '1',
      text: '前往【屏蔽与安全策略】修改默认密码和登录路径，防止以后忘记导致登录不上',
      jumpTab: 'security',
      jumpLabel: '前往【屏蔽与安全策略】',
    },
    {
      num: '2',
      text: '前往【纸条账号管理】，进行登录',
      jumpTab: 'account',
      jumpLabel: '前往【纸条账号管理】',
      subSteps: [
        {
          label: 'a.验证码',
          text: '在下方【短信验证码登录】处输入手机号，发送验证码，点击【短信验证码登录】即登陆成功。建议在上方【登录密码】处设置登录密码，后续登录过期可自动续登',
        },
        {
          label: 'b.密码',
          text: '在【账号凭证配置】处输入手机号和密码，其他留空即可，分别点击【直接加密保存以上配置】和【用所填手机号 + 密码立即登录换新 Token】',
        },
      ],
    },
    {
      num: '3',
      text: '设置完成！点击左上角【返回前端】开始享受！',
      isReturnHome: true,
    },
  ],
};
