import React from 'react';
import styles from './Header.module.css';

type HeaderProps = {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
};

const Header: React.FC<HeaderProps> = ({ theme, onToggleTheme }) => {
  return (
    <header className={styles.header}>
      <h1 className={styles.title}>Fit file editor for swim activities</h1>
      <button
        onClick={onToggleTheme}
        className={styles.themeToggle}
        title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
      >
        {theme === 'light' ? '🌙' : '☀️'}
      </button>
    </header>
  );
};

export default Header;
