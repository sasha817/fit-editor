import React from 'react';
import styles from './Button.module.css';

type ButtonVariant = 'primary' | 'success' | 'secondary' | 'ghost' | 'danger';

type ButtonProps = {
  variant?: ButtonVariant;
  onClick?: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  style?: React.CSSProperties;
  title?: string;
};

const Button: React.FC<ButtonProps> = ({
  variant = 'primary',
  onClick,
  disabled,
  children,
  style,
  title,
}) => {
  return (
    <button
      className={`${styles.button} ${styles[variant]}`}
      onClick={onClick}
      disabled={disabled}
      style={style}
      title={title}
    >
      {children}
    </button>
  );
};

export default Button;
