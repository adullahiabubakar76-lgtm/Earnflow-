import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'supabase/**/*', 'bot/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
