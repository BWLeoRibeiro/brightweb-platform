declare module "*.module.css" {
  const classes: { readonly [key: string]: string };
  export default classes;
}

declare var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
