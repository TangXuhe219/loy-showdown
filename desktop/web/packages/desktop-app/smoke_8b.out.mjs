var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react.production.js
var require_react_production = __commonJS({
  "../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react.production.js"(exports) {
    "use strict";
    var REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element");
    var REACT_PORTAL_TYPE = Symbol.for("react.portal");
    var REACT_FRAGMENT_TYPE = Symbol.for("react.fragment");
    var REACT_STRICT_MODE_TYPE = Symbol.for("react.strict_mode");
    var REACT_PROFILER_TYPE = Symbol.for("react.profiler");
    var REACT_CONSUMER_TYPE = Symbol.for("react.consumer");
    var REACT_CONTEXT_TYPE = Symbol.for("react.context");
    var REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref");
    var REACT_SUSPENSE_TYPE = Symbol.for("react.suspense");
    var REACT_MEMO_TYPE = Symbol.for("react.memo");
    var REACT_LAZY_TYPE = Symbol.for("react.lazy");
    var REACT_ACTIVITY_TYPE = Symbol.for("react.activity");
    var MAYBE_ITERATOR_SYMBOL = Symbol.iterator;
    function getIteratorFn(maybeIterable) {
      if (null === maybeIterable || "object" !== typeof maybeIterable) return null;
      maybeIterable = MAYBE_ITERATOR_SYMBOL && maybeIterable[MAYBE_ITERATOR_SYMBOL] || maybeIterable["@@iterator"];
      return "function" === typeof maybeIterable ? maybeIterable : null;
    }
    var ReactNoopUpdateQueue = {
      isMounted: function() {
        return false;
      },
      enqueueForceUpdate: function() {
      },
      enqueueReplaceState: function() {
      },
      enqueueSetState: function() {
      }
    };
    var assign = Object.assign;
    var emptyObject = {};
    function Component(props, context, updater) {
      this.props = props;
      this.context = context;
      this.refs = emptyObject;
      this.updater = updater || ReactNoopUpdateQueue;
    }
    Component.prototype.isReactComponent = {};
    Component.prototype.setState = function(partialState, callback) {
      if ("object" !== typeof partialState && "function" !== typeof partialState && null != partialState)
        throw Error(
          "takes an object of state variables to update or a function which returns an object of state variables."
        );
      this.updater.enqueueSetState(this, partialState, callback, "setState");
    };
    Component.prototype.forceUpdate = function(callback) {
      this.updater.enqueueForceUpdate(this, callback, "forceUpdate");
    };
    function ComponentDummy() {
    }
    ComponentDummy.prototype = Component.prototype;
    function PureComponent(props, context, updater) {
      this.props = props;
      this.context = context;
      this.refs = emptyObject;
      this.updater = updater || ReactNoopUpdateQueue;
    }
    var pureComponentPrototype = PureComponent.prototype = new ComponentDummy();
    pureComponentPrototype.constructor = PureComponent;
    assign(pureComponentPrototype, Component.prototype);
    pureComponentPrototype.isPureReactComponent = true;
    var isArrayImpl = Array.isArray;
    function noop2() {
    }
    var ReactSharedInternals = { H: null, A: null, T: null, S: null };
    var hasOwnProperty = Object.prototype.hasOwnProperty;
    function ReactElement(type, key, props) {
      var refProp = props.ref;
      return {
        $$typeof: REACT_ELEMENT_TYPE,
        type,
        key,
        ref: void 0 !== refProp ? refProp : null,
        props
      };
    }
    function cloneAndReplaceKey(oldElement, newKey) {
      return ReactElement(oldElement.type, newKey, oldElement.props);
    }
    function isValidElement2(object) {
      return "object" === typeof object && null !== object && object.$$typeof === REACT_ELEMENT_TYPE;
    }
    function escape2(key) {
      var escaperLookup = { "=": "=0", ":": "=2" };
      return "$" + key.replace(/[=:]/g, function(match) {
        return escaperLookup[match];
      });
    }
    var userProvidedKeyEscapeRegex = /\/+/g;
    function getElementKey(element, index2) {
      return "object" === typeof element && null !== element && null != element.key ? escape2("" + element.key) : index2.toString(36);
    }
    function resolveThenable(thenable) {
      switch (thenable.status) {
        case "fulfilled":
          return thenable.value;
        case "rejected":
          throw thenable.reason;
        default:
          switch ("string" === typeof thenable.status ? thenable.then(noop2, noop2) : (thenable.status = "pending", thenable.then(
            function(fulfilledValue) {
              "pending" === thenable.status && (thenable.status = "fulfilled", thenable.value = fulfilledValue);
            },
            function(error) {
              "pending" === thenable.status && (thenable.status = "rejected", thenable.reason = error);
            }
          )), thenable.status) {
            case "fulfilled":
              return thenable.value;
            case "rejected":
              throw thenable.reason;
          }
      }
      throw thenable;
    }
    function mapIntoArray(children, array, escapedPrefix, nameSoFar, callback) {
      var type = typeof children;
      if ("undefined" === type || "boolean" === type) children = null;
      var invokeCallback = false;
      if (null === children) invokeCallback = true;
      else
        switch (type) {
          case "bigint":
          case "string":
          case "number":
            invokeCallback = true;
            break;
          case "object":
            switch (children.$$typeof) {
              case REACT_ELEMENT_TYPE:
              case REACT_PORTAL_TYPE:
                invokeCallback = true;
                break;
              case REACT_LAZY_TYPE:
                return invokeCallback = children._init, mapIntoArray(
                  invokeCallback(children._payload),
                  array,
                  escapedPrefix,
                  nameSoFar,
                  callback
                );
            }
        }
      if (invokeCallback)
        return callback = callback(children), invokeCallback = "" === nameSoFar ? "." + getElementKey(children, 0) : nameSoFar, isArrayImpl(callback) ? (escapedPrefix = "", null != invokeCallback && (escapedPrefix = invokeCallback.replace(userProvidedKeyEscapeRegex, "$&/") + "/"), mapIntoArray(callback, array, escapedPrefix, "", function(c) {
          return c;
        })) : null != callback && (isValidElement2(callback) && (callback = cloneAndReplaceKey(
          callback,
          escapedPrefix + (null == callback.key || children && children.key === callback.key ? "" : ("" + callback.key).replace(
            userProvidedKeyEscapeRegex,
            "$&/"
          ) + "/") + invokeCallback
        )), array.push(callback)), 1;
      invokeCallback = 0;
      var nextNamePrefix = "" === nameSoFar ? "." : nameSoFar + ":";
      if (isArrayImpl(children))
        for (var i = 0; i < children.length; i++)
          nameSoFar = children[i], type = nextNamePrefix + getElementKey(nameSoFar, i), invokeCallback += mapIntoArray(
            nameSoFar,
            array,
            escapedPrefix,
            type,
            callback
          );
      else if (i = getIteratorFn(children), "function" === typeof i)
        for (children = i.call(children), i = 0; !(nameSoFar = children.next()).done; )
          nameSoFar = nameSoFar.value, type = nextNamePrefix + getElementKey(nameSoFar, i++), invokeCallback += mapIntoArray(
            nameSoFar,
            array,
            escapedPrefix,
            type,
            callback
          );
      else if ("object" === type) {
        if ("function" === typeof children.then)
          return mapIntoArray(
            resolveThenable(children),
            array,
            escapedPrefix,
            nameSoFar,
            callback
          );
        array = String(children);
        throw Error(
          "Objects are not valid as a React child (found: " + ("[object Object]" === array ? "object with keys {" + Object.keys(children).join(", ") + "}" : array) + "). If you meant to render a collection of children, use an array instead."
        );
      }
      return invokeCallback;
    }
    function mapChildren(children, func, context) {
      if (null == children) return children;
      var result = [], count = 0;
      mapIntoArray(children, result, "", "", function(child) {
        return func.call(context, child, count++);
      });
      return result;
    }
    function lazyInitializer(payload) {
      if (-1 === payload._status) {
        var ctor = payload._result;
        ctor = ctor();
        ctor.then(
          function(moduleObject) {
            if (0 === payload._status || -1 === payload._status)
              payload._status = 1, payload._result = moduleObject;
          },
          function(error) {
            if (0 === payload._status || -1 === payload._status)
              payload._status = 2, payload._result = error;
          }
        );
        -1 === payload._status && (payload._status = 0, payload._result = ctor);
      }
      if (1 === payload._status) return payload._result.default;
      throw payload._result;
    }
    var reportGlobalError = "function" === typeof reportError ? reportError : function(error) {
      if ("object" === typeof window && "function" === typeof window.ErrorEvent) {
        var event = new window.ErrorEvent("error", {
          bubbles: true,
          cancelable: true,
          message: "object" === typeof error && null !== error && "string" === typeof error.message ? String(error.message) : String(error),
          error
        });
        if (!window.dispatchEvent(event)) return;
      } else if ("object" === typeof process && "function" === typeof process.emit) {
        process.emit("uncaughtException", error);
        return;
      }
      console.error(error);
    };
    var Children2 = {
      map: mapChildren,
      forEach: function(children, forEachFunc, forEachContext) {
        mapChildren(
          children,
          function() {
            forEachFunc.apply(this, arguments);
          },
          forEachContext
        );
      },
      count: function(children) {
        var n = 0;
        mapChildren(children, function() {
          n++;
        });
        return n;
      },
      toArray: function(children) {
        return mapChildren(children, function(child) {
          return child;
        }) || [];
      },
      only: function(children) {
        if (!isValidElement2(children))
          throw Error(
            "React.Children.only expected to receive a single React element child."
          );
        return children;
      }
    };
    exports.Activity = REACT_ACTIVITY_TYPE;
    exports.Children = Children2;
    exports.Component = Component;
    exports.Fragment = REACT_FRAGMENT_TYPE;
    exports.Profiler = REACT_PROFILER_TYPE;
    exports.PureComponent = PureComponent;
    exports.StrictMode = REACT_STRICT_MODE_TYPE;
    exports.Suspense = REACT_SUSPENSE_TYPE;
    exports.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = ReactSharedInternals;
    exports.__COMPILER_RUNTIME = {
      __proto__: null,
      c: function(size) {
        return ReactSharedInternals.H.useMemoCache(size);
      }
    };
    exports.cache = function(fn) {
      return function() {
        return fn.apply(null, arguments);
      };
    };
    exports.cacheSignal = function() {
      return null;
    };
    exports.cloneElement = function(element, config, children) {
      if (null === element || void 0 === element)
        throw Error(
          "The argument must be a React element, but you passed " + element + "."
        );
      var props = assign({}, element.props), key = element.key;
      if (null != config)
        for (propName in void 0 !== config.key && (key = "" + config.key), config)
          !hasOwnProperty.call(config, propName) || "key" === propName || "__self" === propName || "__source" === propName || "ref" === propName && void 0 === config.ref || (props[propName] = config[propName]);
      var propName = arguments.length - 2;
      if (1 === propName) props.children = children;
      else if (1 < propName) {
        for (var childArray = Array(propName), i = 0; i < propName; i++)
          childArray[i] = arguments[i + 2];
        props.children = childArray;
      }
      return ReactElement(element.type, key, props);
    };
    exports.createContext = function(defaultValue) {
      defaultValue = {
        $$typeof: REACT_CONTEXT_TYPE,
        _currentValue: defaultValue,
        _currentValue2: defaultValue,
        _threadCount: 0,
        Provider: null,
        Consumer: null
      };
      defaultValue.Provider = defaultValue;
      defaultValue.Consumer = {
        $$typeof: REACT_CONSUMER_TYPE,
        _context: defaultValue
      };
      return defaultValue;
    };
    exports.createElement = function(type, config, children) {
      var propName, props = {}, key = null;
      if (null != config)
        for (propName in void 0 !== config.key && (key = "" + config.key), config)
          hasOwnProperty.call(config, propName) && "key" !== propName && "__self" !== propName && "__source" !== propName && (props[propName] = config[propName]);
      var childrenLength = arguments.length - 2;
      if (1 === childrenLength) props.children = children;
      else if (1 < childrenLength) {
        for (var childArray = Array(childrenLength), i = 0; i < childrenLength; i++)
          childArray[i] = arguments[i + 2];
        props.children = childArray;
      }
      if (type && type.defaultProps)
        for (propName in childrenLength = type.defaultProps, childrenLength)
          void 0 === props[propName] && (props[propName] = childrenLength[propName]);
      return ReactElement(type, key, props);
    };
    exports.createRef = function() {
      return { current: null };
    };
    exports.forwardRef = function(render) {
      return { $$typeof: REACT_FORWARD_REF_TYPE, render };
    };
    exports.isValidElement = isValidElement2;
    exports.lazy = function(ctor) {
      return {
        $$typeof: REACT_LAZY_TYPE,
        _payload: { _status: -1, _result: ctor },
        _init: lazyInitializer
      };
    };
    exports.memo = function(type, compare) {
      return {
        $$typeof: REACT_MEMO_TYPE,
        type,
        compare: void 0 === compare ? null : compare
      };
    };
    exports.startTransition = function(scope) {
      var prevTransition = ReactSharedInternals.T, currentTransition = {};
      ReactSharedInternals.T = currentTransition;
      try {
        var returnValue = scope(), onStartTransitionFinish = ReactSharedInternals.S;
        null !== onStartTransitionFinish && onStartTransitionFinish(currentTransition, returnValue);
        "object" === typeof returnValue && null !== returnValue && "function" === typeof returnValue.then && returnValue.then(noop2, reportGlobalError);
      } catch (error) {
        reportGlobalError(error);
      } finally {
        null !== prevTransition && null !== currentTransition.types && (prevTransition.types = currentTransition.types), ReactSharedInternals.T = prevTransition;
      }
    };
    exports.unstable_useCacheRefresh = function() {
      return ReactSharedInternals.H.useCacheRefresh();
    };
    exports.use = function(usable) {
      return ReactSharedInternals.H.use(usable);
    };
    exports.useActionState = function(action, initialState, permalink) {
      return ReactSharedInternals.H.useActionState(action, initialState, permalink);
    };
    exports.useCallback = function(callback, deps) {
      return ReactSharedInternals.H.useCallback(callback, deps);
    };
    exports.useContext = function(Context) {
      return ReactSharedInternals.H.useContext(Context);
    };
    exports.useDebugValue = function() {
    };
    exports.useDeferredValue = function(value, initialValue) {
      return ReactSharedInternals.H.useDeferredValue(value, initialValue);
    };
    exports.useEffect = function(create, deps) {
      return ReactSharedInternals.H.useEffect(create, deps);
    };
    exports.useEffectEvent = function(callback) {
      return ReactSharedInternals.H.useEffectEvent(callback);
    };
    exports.useId = function() {
      return ReactSharedInternals.H.useId();
    };
    exports.useImperativeHandle = function(ref, create, deps) {
      return ReactSharedInternals.H.useImperativeHandle(ref, create, deps);
    };
    exports.useInsertionEffect = function(create, deps) {
      return ReactSharedInternals.H.useInsertionEffect(create, deps);
    };
    exports.useLayoutEffect = function(create, deps) {
      return ReactSharedInternals.H.useLayoutEffect(create, deps);
    };
    exports.useMemo = function(create, deps) {
      return ReactSharedInternals.H.useMemo(create, deps);
    };
    exports.useOptimistic = function(passthrough, reducer) {
      return ReactSharedInternals.H.useOptimistic(passthrough, reducer);
    };
    exports.useReducer = function(reducer, initialArg, init2) {
      return ReactSharedInternals.H.useReducer(reducer, initialArg, init2);
    };
    exports.useRef = function(initialValue) {
      return ReactSharedInternals.H.useRef(initialValue);
    };
    exports.useState = function(initialState) {
      return ReactSharedInternals.H.useState(initialState);
    };
    exports.useSyncExternalStore = function(subscribe, getSnapshot, getServerSnapshot) {
      return ReactSharedInternals.H.useSyncExternalStore(
        subscribe,
        getSnapshot,
        getServerSnapshot
      );
    };
    exports.useTransition = function() {
      return ReactSharedInternals.H.useTransition();
    };
    exports.version = "19.2.8";
  }
});

// ../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react.development.js
var require_react_development = __commonJS({
  "../../../node_modules/.pnpm/react@19.2.8/node_modules/react/cjs/react.development.js"(exports, module) {
    "use strict";
    "production" !== process.env.NODE_ENV && (function() {
      function defineDeprecationWarning(methodName, info) {
        Object.defineProperty(Component.prototype, methodName, {
          get: function() {
            console.warn(
              "%s(...) is deprecated in plain JavaScript React classes. %s",
              info[0],
              info[1]
            );
          }
        });
      }
      function getIteratorFn(maybeIterable) {
        if (null === maybeIterable || "object" !== typeof maybeIterable)
          return null;
        maybeIterable = MAYBE_ITERATOR_SYMBOL && maybeIterable[MAYBE_ITERATOR_SYMBOL] || maybeIterable["@@iterator"];
        return "function" === typeof maybeIterable ? maybeIterable : null;
      }
      function warnNoop(publicInstance, callerName) {
        publicInstance = (publicInstance = publicInstance.constructor) && (publicInstance.displayName || publicInstance.name) || "ReactClass";
        var warningKey = publicInstance + "." + callerName;
        didWarnStateUpdateForUnmountedComponent[warningKey] || (console.error(
          "Can't call %s on a component that is not yet mounted. This is a no-op, but it might indicate a bug in your application. Instead, assign to `this.state` directly or define a `state = {};` class property with the desired state in the %s component.",
          callerName,
          publicInstance
        ), didWarnStateUpdateForUnmountedComponent[warningKey] = true);
      }
      function Component(props, context, updater) {
        this.props = props;
        this.context = context;
        this.refs = emptyObject;
        this.updater = updater || ReactNoopUpdateQueue;
      }
      function ComponentDummy() {
      }
      function PureComponent(props, context, updater) {
        this.props = props;
        this.context = context;
        this.refs = emptyObject;
        this.updater = updater || ReactNoopUpdateQueue;
      }
      function noop2() {
      }
      function testStringCoercion(value) {
        return "" + value;
      }
      function checkKeyStringCoercion(value) {
        try {
          testStringCoercion(value);
          var JSCompiler_inline_result = false;
        } catch (e) {
          JSCompiler_inline_result = true;
        }
        if (JSCompiler_inline_result) {
          JSCompiler_inline_result = console;
          var JSCompiler_temp_const = JSCompiler_inline_result.error;
          var JSCompiler_inline_result$jscomp$0 = "function" === typeof Symbol && Symbol.toStringTag && value[Symbol.toStringTag] || value.constructor.name || "Object";
          JSCompiler_temp_const.call(
            JSCompiler_inline_result,
            "The provided key is an unsupported type %s. This value must be coerced to a string before using it here.",
            JSCompiler_inline_result$jscomp$0
          );
          return testStringCoercion(value);
        }
      }
      function getComponentNameFromType(type) {
        if (null == type) return null;
        if ("function" === typeof type)
          return type.$$typeof === REACT_CLIENT_REFERENCE ? null : type.displayName || type.name || null;
        if ("string" === typeof type) return type;
        switch (type) {
          case REACT_FRAGMENT_TYPE:
            return "Fragment";
          case REACT_PROFILER_TYPE:
            return "Profiler";
          case REACT_STRICT_MODE_TYPE:
            return "StrictMode";
          case REACT_SUSPENSE_TYPE:
            return "Suspense";
          case REACT_SUSPENSE_LIST_TYPE:
            return "SuspenseList";
          case REACT_ACTIVITY_TYPE:
            return "Activity";
        }
        if ("object" === typeof type)
          switch ("number" === typeof type.tag && console.error(
            "Received an unexpected object in getComponentNameFromType(). This is likely a bug in React. Please file an issue."
          ), type.$$typeof) {
            case REACT_PORTAL_TYPE:
              return "Portal";
            case REACT_CONTEXT_TYPE:
              return type.displayName || "Context";
            case REACT_CONSUMER_TYPE:
              return (type._context.displayName || "Context") + ".Consumer";
            case REACT_FORWARD_REF_TYPE:
              var innerType = type.render;
              type = type.displayName;
              type || (type = innerType.displayName || innerType.name || "", type = "" !== type ? "ForwardRef(" + type + ")" : "ForwardRef");
              return type;
            case REACT_MEMO_TYPE:
              return innerType = type.displayName || null, null !== innerType ? innerType : getComponentNameFromType(type.type) || "Memo";
            case REACT_LAZY_TYPE:
              innerType = type._payload;
              type = type._init;
              try {
                return getComponentNameFromType(type(innerType));
              } catch (x) {
              }
          }
        return null;
      }
      function getTaskName(type) {
        if (type === REACT_FRAGMENT_TYPE) return "<>";
        if ("object" === typeof type && null !== type && type.$$typeof === REACT_LAZY_TYPE)
          return "<...>";
        try {
          var name = getComponentNameFromType(type);
          return name ? "<" + name + ">" : "<...>";
        } catch (x) {
          return "<...>";
        }
      }
      function getOwner() {
        var dispatcher = ReactSharedInternals.A;
        return null === dispatcher ? null : dispatcher.getOwner();
      }
      function UnknownOwner() {
        return Error("react-stack-top-frame");
      }
      function hasValidKey(config) {
        if (hasOwnProperty.call(config, "key")) {
          var getter = Object.getOwnPropertyDescriptor(config, "key").get;
          if (getter && getter.isReactWarning) return false;
        }
        return void 0 !== config.key;
      }
      function defineKeyPropWarningGetter(props, displayName) {
        function warnAboutAccessingKey() {
          specialPropKeyWarningShown || (specialPropKeyWarningShown = true, console.error(
            "%s: `key` is not a prop. Trying to access it will result in `undefined` being returned. If you need to access the same value within the child component, you should pass it as a different prop. (https://react.dev/link/special-props)",
            displayName
          ));
        }
        warnAboutAccessingKey.isReactWarning = true;
        Object.defineProperty(props, "key", {
          get: warnAboutAccessingKey,
          configurable: true
        });
      }
      function elementRefGetterWithDeprecationWarning() {
        var componentName = getComponentNameFromType(this.type);
        didWarnAboutElementRef[componentName] || (didWarnAboutElementRef[componentName] = true, console.error(
          "Accessing element.ref was removed in React 19. ref is now a regular prop. It will be removed from the JSX Element type in a future release."
        ));
        componentName = this.props.ref;
        return void 0 !== componentName ? componentName : null;
      }
      function ReactElement(type, key, props, owner, debugStack, debugTask) {
        var refProp = props.ref;
        type = {
          $$typeof: REACT_ELEMENT_TYPE,
          type,
          key,
          props,
          _owner: owner
        };
        null !== (void 0 !== refProp ? refProp : null) ? Object.defineProperty(type, "ref", {
          enumerable: false,
          get: elementRefGetterWithDeprecationWarning
        }) : Object.defineProperty(type, "ref", { enumerable: false, value: null });
        type._store = {};
        Object.defineProperty(type._store, "validated", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: 0
        });
        Object.defineProperty(type, "_debugInfo", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: null
        });
        Object.defineProperty(type, "_debugStack", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: debugStack
        });
        Object.defineProperty(type, "_debugTask", {
          configurable: false,
          enumerable: false,
          writable: true,
          value: debugTask
        });
        Object.freeze && (Object.freeze(type.props), Object.freeze(type));
        return type;
      }
      function cloneAndReplaceKey(oldElement, newKey) {
        newKey = ReactElement(
          oldElement.type,
          newKey,
          oldElement.props,
          oldElement._owner,
          oldElement._debugStack,
          oldElement._debugTask
        );
        oldElement._store && (newKey._store.validated = oldElement._store.validated);
        return newKey;
      }
      function validateChildKeys(node) {
        isValidElement2(node) ? node._store && (node._store.validated = 1) : "object" === typeof node && null !== node && node.$$typeof === REACT_LAZY_TYPE && ("fulfilled" === node._payload.status ? isValidElement2(node._payload.value) && node._payload.value._store && (node._payload.value._store.validated = 1) : node._store && (node._store.validated = 1));
      }
      function isValidElement2(object) {
        return "object" === typeof object && null !== object && object.$$typeof === REACT_ELEMENT_TYPE;
      }
      function escape2(key) {
        var escaperLookup = { "=": "=0", ":": "=2" };
        return "$" + key.replace(/[=:]/g, function(match) {
          return escaperLookup[match];
        });
      }
      function getElementKey(element, index2) {
        return "object" === typeof element && null !== element && null != element.key ? (checkKeyStringCoercion(element.key), escape2("" + element.key)) : index2.toString(36);
      }
      function resolveThenable(thenable) {
        switch (thenable.status) {
          case "fulfilled":
            return thenable.value;
          case "rejected":
            throw thenable.reason;
          default:
            switch ("string" === typeof thenable.status ? thenable.then(noop2, noop2) : (thenable.status = "pending", thenable.then(
              function(fulfilledValue) {
                "pending" === thenable.status && (thenable.status = "fulfilled", thenable.value = fulfilledValue);
              },
              function(error) {
                "pending" === thenable.status && (thenable.status = "rejected", thenable.reason = error);
              }
            )), thenable.status) {
              case "fulfilled":
                return thenable.value;
              case "rejected":
                throw thenable.reason;
            }
        }
        throw thenable;
      }
      function mapIntoArray(children, array, escapedPrefix, nameSoFar, callback) {
        var type = typeof children;
        if ("undefined" === type || "boolean" === type) children = null;
        var invokeCallback = false;
        if (null === children) invokeCallback = true;
        else
          switch (type) {
            case "bigint":
            case "string":
            case "number":
              invokeCallback = true;
              break;
            case "object":
              switch (children.$$typeof) {
                case REACT_ELEMENT_TYPE:
                case REACT_PORTAL_TYPE:
                  invokeCallback = true;
                  break;
                case REACT_LAZY_TYPE:
                  return invokeCallback = children._init, mapIntoArray(
                    invokeCallback(children._payload),
                    array,
                    escapedPrefix,
                    nameSoFar,
                    callback
                  );
              }
          }
        if (invokeCallback) {
          invokeCallback = children;
          callback = callback(invokeCallback);
          var childKey = "" === nameSoFar ? "." + getElementKey(invokeCallback, 0) : nameSoFar;
          isArrayImpl(callback) ? (escapedPrefix = "", null != childKey && (escapedPrefix = childKey.replace(userProvidedKeyEscapeRegex, "$&/") + "/"), mapIntoArray(callback, array, escapedPrefix, "", function(c) {
            return c;
          })) : null != callback && (isValidElement2(callback) && (null != callback.key && (invokeCallback && invokeCallback.key === callback.key || checkKeyStringCoercion(callback.key)), escapedPrefix = cloneAndReplaceKey(
            callback,
            escapedPrefix + (null == callback.key || invokeCallback && invokeCallback.key === callback.key ? "" : ("" + callback.key).replace(
              userProvidedKeyEscapeRegex,
              "$&/"
            ) + "/") + childKey
          ), "" !== nameSoFar && null != invokeCallback && isValidElement2(invokeCallback) && null == invokeCallback.key && invokeCallback._store && !invokeCallback._store.validated && (escapedPrefix._store.validated = 2), callback = escapedPrefix), array.push(callback));
          return 1;
        }
        invokeCallback = 0;
        childKey = "" === nameSoFar ? "." : nameSoFar + ":";
        if (isArrayImpl(children))
          for (var i = 0; i < children.length; i++)
            nameSoFar = children[i], type = childKey + getElementKey(nameSoFar, i), invokeCallback += mapIntoArray(
              nameSoFar,
              array,
              escapedPrefix,
              type,
              callback
            );
        else if (i = getIteratorFn(children), "function" === typeof i)
          for (i === children.entries && (didWarnAboutMaps || console.warn(
            "Using Maps as children is not supported. Use an array of keyed ReactElements instead."
          ), didWarnAboutMaps = true), children = i.call(children), i = 0; !(nameSoFar = children.next()).done; )
            nameSoFar = nameSoFar.value, type = childKey + getElementKey(nameSoFar, i++), invokeCallback += mapIntoArray(
              nameSoFar,
              array,
              escapedPrefix,
              type,
              callback
            );
        else if ("object" === type) {
          if ("function" === typeof children.then)
            return mapIntoArray(
              resolveThenable(children),
              array,
              escapedPrefix,
              nameSoFar,
              callback
            );
          array = String(children);
          throw Error(
            "Objects are not valid as a React child (found: " + ("[object Object]" === array ? "object with keys {" + Object.keys(children).join(", ") + "}" : array) + "). If you meant to render a collection of children, use an array instead."
          );
        }
        return invokeCallback;
      }
      function mapChildren(children, func, context) {
        if (null == children) return children;
        var result = [], count = 0;
        mapIntoArray(children, result, "", "", function(child) {
          return func.call(context, child, count++);
        });
        return result;
      }
      function lazyInitializer(payload) {
        if (-1 === payload._status) {
          var ioInfo = payload._ioInfo;
          null != ioInfo && (ioInfo.start = ioInfo.end = performance.now());
          ioInfo = payload._result;
          var thenable = ioInfo();
          thenable.then(
            function(moduleObject) {
              if (0 === payload._status || -1 === payload._status) {
                payload._status = 1;
                payload._result = moduleObject;
                var _ioInfo = payload._ioInfo;
                null != _ioInfo && (_ioInfo.end = performance.now());
                void 0 === thenable.status && (thenable.status = "fulfilled", thenable.value = moduleObject);
              }
            },
            function(error) {
              if (0 === payload._status || -1 === payload._status) {
                payload._status = 2;
                payload._result = error;
                var _ioInfo2 = payload._ioInfo;
                null != _ioInfo2 && (_ioInfo2.end = performance.now());
                void 0 === thenable.status && (thenable.status = "rejected", thenable.reason = error);
              }
            }
          );
          ioInfo = payload._ioInfo;
          if (null != ioInfo) {
            ioInfo.value = thenable;
            var displayName = thenable.displayName;
            "string" === typeof displayName && (ioInfo.name = displayName);
          }
          -1 === payload._status && (payload._status = 0, payload._result = thenable);
        }
        if (1 === payload._status)
          return ioInfo = payload._result, void 0 === ioInfo && console.error(
            "lazy: Expected the result of a dynamic import() call. Instead received: %s\n\nYour code should look like: \n  const MyComponent = lazy(() => import('./MyComponent'))\n\nDid you accidentally put curly braces around the import?",
            ioInfo
          ), "default" in ioInfo || console.error(
            "lazy: Expected the result of a dynamic import() call. Instead received: %s\n\nYour code should look like: \n  const MyComponent = lazy(() => import('./MyComponent'))",
            ioInfo
          ), ioInfo.default;
        throw payload._result;
      }
      function resolveDispatcher() {
        var dispatcher = ReactSharedInternals.H;
        null === dispatcher && console.error(
          "Invalid hook call. Hooks can only be called inside of the body of a function component. This could happen for one of the following reasons:\n1. You might have mismatching versions of React and the renderer (such as React DOM)\n2. You might be breaking the Rules of Hooks\n3. You might have more than one copy of React in the same app\nSee https://react.dev/link/invalid-hook-call for tips about how to debug and fix this problem."
        );
        return dispatcher;
      }
      function releaseAsyncTransition() {
        ReactSharedInternals.asyncTransitions--;
      }
      function enqueueTask(task) {
        if (null === enqueueTaskImpl)
          try {
            var requireString = ("require" + Math.random()).slice(0, 7);
            enqueueTaskImpl = (module && module[requireString]).call(
              module,
              "timers"
            ).setImmediate;
          } catch (_err) {
            enqueueTaskImpl = function(callback) {
              false === didWarnAboutMessageChannel && (didWarnAboutMessageChannel = true, "undefined" === typeof MessageChannel && console.error(
                "This browser does not have a MessageChannel implementation, so enqueuing tasks via await act(async () => ...) will fail. Please file an issue at https://github.com/facebook/react/issues if you encounter this warning."
              ));
              var channel = new MessageChannel();
              channel.port1.onmessage = callback;
              channel.port2.postMessage(void 0);
            };
          }
        return enqueueTaskImpl(task);
      }
      function aggregateErrors(errors) {
        return 1 < errors.length && "function" === typeof AggregateError ? new AggregateError(errors) : errors[0];
      }
      function popActScope(prevActQueue, prevActScopeDepth) {
        prevActScopeDepth !== actScopeDepth - 1 && console.error(
          "You seem to have overlapping act() calls, this is not supported. Be sure to await previous act() calls before making a new one. "
        );
        actScopeDepth = prevActScopeDepth;
      }
      function recursivelyFlushAsyncActWork(returnValue, resolve, reject) {
        var queue = ReactSharedInternals.actQueue;
        if (null !== queue)
          if (0 !== queue.length)
            try {
              flushActQueue(queue);
              enqueueTask(function() {
                return recursivelyFlushAsyncActWork(returnValue, resolve, reject);
              });
              return;
            } catch (error) {
              ReactSharedInternals.thrownErrors.push(error);
            }
          else ReactSharedInternals.actQueue = null;
        0 < ReactSharedInternals.thrownErrors.length ? (queue = aggregateErrors(ReactSharedInternals.thrownErrors), ReactSharedInternals.thrownErrors.length = 0, reject(queue)) : resolve(returnValue);
      }
      function flushActQueue(queue) {
        if (!isFlushing) {
          isFlushing = true;
          var i = 0;
          try {
            for (; i < queue.length; i++) {
              var callback = queue[i];
              do {
                ReactSharedInternals.didUsePromise = false;
                var continuation = callback(false);
                if (null !== continuation) {
                  if (ReactSharedInternals.didUsePromise) {
                    queue[i] = callback;
                    queue.splice(0, i);
                    return;
                  }
                  callback = continuation;
                } else break;
              } while (1);
            }
            queue.length = 0;
          } catch (error) {
            queue.splice(0, i + 1), ReactSharedInternals.thrownErrors.push(error);
          } finally {
            isFlushing = false;
          }
        }
      }
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart(Error());
      var REACT_ELEMENT_TYPE = Symbol.for("react.transitional.element"), REACT_PORTAL_TYPE = Symbol.for("react.portal"), REACT_FRAGMENT_TYPE = Symbol.for("react.fragment"), REACT_STRICT_MODE_TYPE = Symbol.for("react.strict_mode"), REACT_PROFILER_TYPE = Symbol.for("react.profiler"), REACT_CONSUMER_TYPE = Symbol.for("react.consumer"), REACT_CONTEXT_TYPE = Symbol.for("react.context"), REACT_FORWARD_REF_TYPE = Symbol.for("react.forward_ref"), REACT_SUSPENSE_TYPE = Symbol.for("react.suspense"), REACT_SUSPENSE_LIST_TYPE = Symbol.for("react.suspense_list"), REACT_MEMO_TYPE = Symbol.for("react.memo"), REACT_LAZY_TYPE = Symbol.for("react.lazy"), REACT_ACTIVITY_TYPE = Symbol.for("react.activity"), MAYBE_ITERATOR_SYMBOL = Symbol.iterator, didWarnStateUpdateForUnmountedComponent = {}, ReactNoopUpdateQueue = {
        isMounted: function() {
          return false;
        },
        enqueueForceUpdate: function(publicInstance) {
          warnNoop(publicInstance, "forceUpdate");
        },
        enqueueReplaceState: function(publicInstance) {
          warnNoop(publicInstance, "replaceState");
        },
        enqueueSetState: function(publicInstance) {
          warnNoop(publicInstance, "setState");
        }
      }, assign = Object.assign, emptyObject = {};
      Object.freeze(emptyObject);
      Component.prototype.isReactComponent = {};
      Component.prototype.setState = function(partialState, callback) {
        if ("object" !== typeof partialState && "function" !== typeof partialState && null != partialState)
          throw Error(
            "takes an object of state variables to update or a function which returns an object of state variables."
          );
        this.updater.enqueueSetState(this, partialState, callback, "setState");
      };
      Component.prototype.forceUpdate = function(callback) {
        this.updater.enqueueForceUpdate(this, callback, "forceUpdate");
      };
      var deprecatedAPIs = {
        isMounted: [
          "isMounted",
          "Instead, make sure to clean up subscriptions and pending requests in componentWillUnmount to prevent memory leaks."
        ],
        replaceState: [
          "replaceState",
          "Refactor your code to use setState instead (see https://github.com/facebook/react/issues/3236)."
        ]
      };
      for (fnName in deprecatedAPIs)
        deprecatedAPIs.hasOwnProperty(fnName) && defineDeprecationWarning(fnName, deprecatedAPIs[fnName]);
      ComponentDummy.prototype = Component.prototype;
      deprecatedAPIs = PureComponent.prototype = new ComponentDummy();
      deprecatedAPIs.constructor = PureComponent;
      assign(deprecatedAPIs, Component.prototype);
      deprecatedAPIs.isPureReactComponent = true;
      var isArrayImpl = Array.isArray, REACT_CLIENT_REFERENCE = Symbol.for("react.client.reference"), ReactSharedInternals = {
        H: null,
        A: null,
        T: null,
        S: null,
        actQueue: null,
        asyncTransitions: 0,
        isBatchingLegacy: false,
        didScheduleLegacyUpdate: false,
        didUsePromise: false,
        thrownErrors: [],
        getCurrentStack: null,
        recentlyCreatedOwnerStacks: 0
      }, hasOwnProperty = Object.prototype.hasOwnProperty, createTask = console.createTask ? console.createTask : function() {
        return null;
      };
      deprecatedAPIs = {
        react_stack_bottom_frame: function(callStackForError) {
          return callStackForError();
        }
      };
      var specialPropKeyWarningShown, didWarnAboutOldJSXRuntime;
      var didWarnAboutElementRef = {};
      var unknownOwnerDebugStack = deprecatedAPIs.react_stack_bottom_frame.bind(
        deprecatedAPIs,
        UnknownOwner
      )();
      var unknownOwnerDebugTask = createTask(getTaskName(UnknownOwner));
      var didWarnAboutMaps = false, userProvidedKeyEscapeRegex = /\/+/g, reportGlobalError = "function" === typeof reportError ? reportError : function(error) {
        if ("object" === typeof window && "function" === typeof window.ErrorEvent) {
          var event = new window.ErrorEvent("error", {
            bubbles: true,
            cancelable: true,
            message: "object" === typeof error && null !== error && "string" === typeof error.message ? String(error.message) : String(error),
            error
          });
          if (!window.dispatchEvent(event)) return;
        } else if ("object" === typeof process && "function" === typeof process.emit) {
          process.emit("uncaughtException", error);
          return;
        }
        console.error(error);
      }, didWarnAboutMessageChannel = false, enqueueTaskImpl = null, actScopeDepth = 0, didWarnNoAwaitAct = false, isFlushing = false, queueSeveralMicrotasks = "function" === typeof queueMicrotask ? function(callback) {
        queueMicrotask(function() {
          return queueMicrotask(callback);
        });
      } : enqueueTask;
      deprecatedAPIs = Object.freeze({
        __proto__: null,
        c: function(size) {
          return resolveDispatcher().useMemoCache(size);
        }
      });
      var fnName = {
        map: mapChildren,
        forEach: function(children, forEachFunc, forEachContext) {
          mapChildren(
            children,
            function() {
              forEachFunc.apply(this, arguments);
            },
            forEachContext
          );
        },
        count: function(children) {
          var n = 0;
          mapChildren(children, function() {
            n++;
          });
          return n;
        },
        toArray: function(children) {
          return mapChildren(children, function(child) {
            return child;
          }) || [];
        },
        only: function(children) {
          if (!isValidElement2(children))
            throw Error(
              "React.Children.only expected to receive a single React element child."
            );
          return children;
        }
      };
      exports.Activity = REACT_ACTIVITY_TYPE;
      exports.Children = fnName;
      exports.Component = Component;
      exports.Fragment = REACT_FRAGMENT_TYPE;
      exports.Profiler = REACT_PROFILER_TYPE;
      exports.PureComponent = PureComponent;
      exports.StrictMode = REACT_STRICT_MODE_TYPE;
      exports.Suspense = REACT_SUSPENSE_TYPE;
      exports.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = ReactSharedInternals;
      exports.__COMPILER_RUNTIME = deprecatedAPIs;
      exports.act = function(callback) {
        var prevActQueue = ReactSharedInternals.actQueue, prevActScopeDepth = actScopeDepth;
        actScopeDepth++;
        var queue = ReactSharedInternals.actQueue = null !== prevActQueue ? prevActQueue : [], didAwaitActCall = false;
        try {
          var result = callback();
        } catch (error) {
          ReactSharedInternals.thrownErrors.push(error);
        }
        if (0 < ReactSharedInternals.thrownErrors.length)
          throw popActScope(prevActQueue, prevActScopeDepth), callback = aggregateErrors(ReactSharedInternals.thrownErrors), ReactSharedInternals.thrownErrors.length = 0, callback;
        if (null !== result && "object" === typeof result && "function" === typeof result.then) {
          var thenable = result;
          queueSeveralMicrotasks(function() {
            didAwaitActCall || didWarnNoAwaitAct || (didWarnNoAwaitAct = true, console.error(
              "You called act(async () => ...) without await. This could lead to unexpected testing behaviour, interleaving multiple act calls and mixing their scopes. You should - await act(async () => ...);"
            ));
          });
          return {
            then: function(resolve, reject) {
              didAwaitActCall = true;
              thenable.then(
                function(returnValue) {
                  popActScope(prevActQueue, prevActScopeDepth);
                  if (0 === prevActScopeDepth) {
                    try {
                      flushActQueue(queue), enqueueTask(function() {
                        return recursivelyFlushAsyncActWork(
                          returnValue,
                          resolve,
                          reject
                        );
                      });
                    } catch (error$0) {
                      ReactSharedInternals.thrownErrors.push(error$0);
                    }
                    if (0 < ReactSharedInternals.thrownErrors.length) {
                      var _thrownError = aggregateErrors(
                        ReactSharedInternals.thrownErrors
                      );
                      ReactSharedInternals.thrownErrors.length = 0;
                      reject(_thrownError);
                    }
                  } else resolve(returnValue);
                },
                function(error) {
                  popActScope(prevActQueue, prevActScopeDepth);
                  0 < ReactSharedInternals.thrownErrors.length ? (error = aggregateErrors(
                    ReactSharedInternals.thrownErrors
                  ), ReactSharedInternals.thrownErrors.length = 0, reject(error)) : reject(error);
                }
              );
            }
          };
        }
        var returnValue$jscomp$0 = result;
        popActScope(prevActQueue, prevActScopeDepth);
        0 === prevActScopeDepth && (flushActQueue(queue), 0 !== queue.length && queueSeveralMicrotasks(function() {
          didAwaitActCall || didWarnNoAwaitAct || (didWarnNoAwaitAct = true, console.error(
            "A component suspended inside an `act` scope, but the `act` call was not awaited. When testing React components that depend on asynchronous data, you must await the result:\n\nawait act(() => ...)"
          ));
        }), ReactSharedInternals.actQueue = null);
        if (0 < ReactSharedInternals.thrownErrors.length)
          throw callback = aggregateErrors(ReactSharedInternals.thrownErrors), ReactSharedInternals.thrownErrors.length = 0, callback;
        return {
          then: function(resolve, reject) {
            didAwaitActCall = true;
            0 === prevActScopeDepth ? (ReactSharedInternals.actQueue = queue, enqueueTask(function() {
              return recursivelyFlushAsyncActWork(
                returnValue$jscomp$0,
                resolve,
                reject
              );
            })) : resolve(returnValue$jscomp$0);
          }
        };
      };
      exports.cache = function(fn) {
        return function() {
          return fn.apply(null, arguments);
        };
      };
      exports.cacheSignal = function() {
        return null;
      };
      exports.captureOwnerStack = function() {
        var getCurrentStack = ReactSharedInternals.getCurrentStack;
        return null === getCurrentStack ? null : getCurrentStack();
      };
      exports.cloneElement = function(element, config, children) {
        if (null === element || void 0 === element)
          throw Error(
            "The argument must be a React element, but you passed " + element + "."
          );
        var props = assign({}, element.props), key = element.key, owner = element._owner;
        if (null != config) {
          var JSCompiler_inline_result;
          a: {
            if (hasOwnProperty.call(config, "ref") && (JSCompiler_inline_result = Object.getOwnPropertyDescriptor(
              config,
              "ref"
            ).get) && JSCompiler_inline_result.isReactWarning) {
              JSCompiler_inline_result = false;
              break a;
            }
            JSCompiler_inline_result = void 0 !== config.ref;
          }
          JSCompiler_inline_result && (owner = getOwner());
          hasValidKey(config) && (checkKeyStringCoercion(config.key), key = "" + config.key);
          for (propName in config)
            !hasOwnProperty.call(config, propName) || "key" === propName || "__self" === propName || "__source" === propName || "ref" === propName && void 0 === config.ref || (props[propName] = config[propName]);
        }
        var propName = arguments.length - 2;
        if (1 === propName) props.children = children;
        else if (1 < propName) {
          JSCompiler_inline_result = Array(propName);
          for (var i = 0; i < propName; i++)
            JSCompiler_inline_result[i] = arguments[i + 2];
          props.children = JSCompiler_inline_result;
        }
        props = ReactElement(
          element.type,
          key,
          props,
          owner,
          element._debugStack,
          element._debugTask
        );
        for (key = 2; key < arguments.length; key++)
          validateChildKeys(arguments[key]);
        return props;
      };
      exports.createContext = function(defaultValue) {
        defaultValue = {
          $$typeof: REACT_CONTEXT_TYPE,
          _currentValue: defaultValue,
          _currentValue2: defaultValue,
          _threadCount: 0,
          Provider: null,
          Consumer: null
        };
        defaultValue.Provider = defaultValue;
        defaultValue.Consumer = {
          $$typeof: REACT_CONSUMER_TYPE,
          _context: defaultValue
        };
        defaultValue._currentRenderer = null;
        defaultValue._currentRenderer2 = null;
        return defaultValue;
      };
      exports.createElement = function(type, config, children) {
        for (var i = 2; i < arguments.length; i++)
          validateChildKeys(arguments[i]);
        i = {};
        var key = null;
        if (null != config)
          for (propName in didWarnAboutOldJSXRuntime || !("__self" in config) || "key" in config || (didWarnAboutOldJSXRuntime = true, console.warn(
            "Your app (or one of its dependencies) is using an outdated JSX transform. Update to the modern JSX transform for faster performance: https://react.dev/link/new-jsx-transform"
          )), hasValidKey(config) && (checkKeyStringCoercion(config.key), key = "" + config.key), config)
            hasOwnProperty.call(config, propName) && "key" !== propName && "__self" !== propName && "__source" !== propName && (i[propName] = config[propName]);
        var childrenLength = arguments.length - 2;
        if (1 === childrenLength) i.children = children;
        else if (1 < childrenLength) {
          for (var childArray = Array(childrenLength), _i = 0; _i < childrenLength; _i++)
            childArray[_i] = arguments[_i + 2];
          Object.freeze && Object.freeze(childArray);
          i.children = childArray;
        }
        if (type && type.defaultProps)
          for (propName in childrenLength = type.defaultProps, childrenLength)
            void 0 === i[propName] && (i[propName] = childrenLength[propName]);
        key && defineKeyPropWarningGetter(
          i,
          "function" === typeof type ? type.displayName || type.name || "Unknown" : type
        );
        var propName = 1e4 > ReactSharedInternals.recentlyCreatedOwnerStacks++;
        return ReactElement(
          type,
          key,
          i,
          getOwner(),
          propName ? Error("react-stack-top-frame") : unknownOwnerDebugStack,
          propName ? createTask(getTaskName(type)) : unknownOwnerDebugTask
        );
      };
      exports.createRef = function() {
        var refObject = { current: null };
        Object.seal(refObject);
        return refObject;
      };
      exports.forwardRef = function(render) {
        null != render && render.$$typeof === REACT_MEMO_TYPE ? console.error(
          "forwardRef requires a render function but received a `memo` component. Instead of forwardRef(memo(...)), use memo(forwardRef(...))."
        ) : "function" !== typeof render ? console.error(
          "forwardRef requires a render function but was given %s.",
          null === render ? "null" : typeof render
        ) : 0 !== render.length && 2 !== render.length && console.error(
          "forwardRef render functions accept exactly two parameters: props and ref. %s",
          1 === render.length ? "Did you forget to use the ref parameter?" : "Any additional parameter will be undefined."
        );
        null != render && null != render.defaultProps && console.error(
          "forwardRef render functions do not support defaultProps. Did you accidentally pass a React component?"
        );
        var elementType = { $$typeof: REACT_FORWARD_REF_TYPE, render }, ownName;
        Object.defineProperty(elementType, "displayName", {
          enumerable: false,
          configurable: true,
          get: function() {
            return ownName;
          },
          set: function(name) {
            ownName = name;
            render.name || render.displayName || (Object.defineProperty(render, "name", { value: name }), render.displayName = name);
          }
        });
        return elementType;
      };
      exports.isValidElement = isValidElement2;
      exports.lazy = function(ctor) {
        ctor = { _status: -1, _result: ctor };
        var lazyType = {
          $$typeof: REACT_LAZY_TYPE,
          _payload: ctor,
          _init: lazyInitializer
        }, ioInfo = {
          name: "lazy",
          start: -1,
          end: -1,
          value: null,
          owner: null,
          debugStack: Error("react-stack-top-frame"),
          debugTask: console.createTask ? console.createTask("lazy()") : null
        };
        ctor._ioInfo = ioInfo;
        lazyType._debugInfo = [{ awaited: ioInfo }];
        return lazyType;
      };
      exports.memo = function(type, compare) {
        null == type && console.error(
          "memo: The first argument must be a component. Instead received: %s",
          null === type ? "null" : typeof type
        );
        compare = {
          $$typeof: REACT_MEMO_TYPE,
          type,
          compare: void 0 === compare ? null : compare
        };
        var ownName;
        Object.defineProperty(compare, "displayName", {
          enumerable: false,
          configurable: true,
          get: function() {
            return ownName;
          },
          set: function(name) {
            ownName = name;
            type.name || type.displayName || (Object.defineProperty(type, "name", { value: name }), type.displayName = name);
          }
        });
        return compare;
      };
      exports.startTransition = function(scope) {
        var prevTransition = ReactSharedInternals.T, currentTransition = {};
        currentTransition._updatedFibers = /* @__PURE__ */ new Set();
        ReactSharedInternals.T = currentTransition;
        try {
          var returnValue = scope(), onStartTransitionFinish = ReactSharedInternals.S;
          null !== onStartTransitionFinish && onStartTransitionFinish(currentTransition, returnValue);
          "object" === typeof returnValue && null !== returnValue && "function" === typeof returnValue.then && (ReactSharedInternals.asyncTransitions++, returnValue.then(releaseAsyncTransition, releaseAsyncTransition), returnValue.then(noop2, reportGlobalError));
        } catch (error) {
          reportGlobalError(error);
        } finally {
          null === prevTransition && currentTransition._updatedFibers && (scope = currentTransition._updatedFibers.size, currentTransition._updatedFibers.clear(), 10 < scope && console.warn(
            "Detected a large number of updates inside startTransition. If this is due to a subscription please re-write it to use React provided hooks. Otherwise concurrent mode guarantees are off the table."
          )), null !== prevTransition && null !== currentTransition.types && (null !== prevTransition.types && prevTransition.types !== currentTransition.types && console.error(
            "We expected inner Transitions to have transferred the outer types set and that you cannot add to the outer Transition while inside the inner.This is a bug in React."
          ), prevTransition.types = currentTransition.types), ReactSharedInternals.T = prevTransition;
        }
      };
      exports.unstable_useCacheRefresh = function() {
        return resolveDispatcher().useCacheRefresh();
      };
      exports.use = function(usable) {
        return resolveDispatcher().use(usable);
      };
      exports.useActionState = function(action, initialState, permalink) {
        return resolveDispatcher().useActionState(
          action,
          initialState,
          permalink
        );
      };
      exports.useCallback = function(callback, deps) {
        return resolveDispatcher().useCallback(callback, deps);
      };
      exports.useContext = function(Context) {
        var dispatcher = resolveDispatcher();
        Context.$$typeof === REACT_CONSUMER_TYPE && console.error(
          "Calling useContext(Context.Consumer) is not supported and will cause bugs. Did you mean to call useContext(Context) instead?"
        );
        return dispatcher.useContext(Context);
      };
      exports.useDebugValue = function(value, formatterFn) {
        return resolveDispatcher().useDebugValue(value, formatterFn);
      };
      exports.useDeferredValue = function(value, initialValue) {
        return resolveDispatcher().useDeferredValue(value, initialValue);
      };
      exports.useEffect = function(create, deps) {
        null == create && console.warn(
          "React Hook useEffect requires an effect callback. Did you forget to pass a callback to the hook?"
        );
        return resolveDispatcher().useEffect(create, deps);
      };
      exports.useEffectEvent = function(callback) {
        return resolveDispatcher().useEffectEvent(callback);
      };
      exports.useId = function() {
        return resolveDispatcher().useId();
      };
      exports.useImperativeHandle = function(ref, create, deps) {
        return resolveDispatcher().useImperativeHandle(ref, create, deps);
      };
      exports.useInsertionEffect = function(create, deps) {
        null == create && console.warn(
          "React Hook useInsertionEffect requires an effect callback. Did you forget to pass a callback to the hook?"
        );
        return resolveDispatcher().useInsertionEffect(create, deps);
      };
      exports.useLayoutEffect = function(create, deps) {
        null == create && console.warn(
          "React Hook useLayoutEffect requires an effect callback. Did you forget to pass a callback to the hook?"
        );
        return resolveDispatcher().useLayoutEffect(create, deps);
      };
      exports.useMemo = function(create, deps) {
        return resolveDispatcher().useMemo(create, deps);
      };
      exports.useOptimistic = function(passthrough, reducer) {
        return resolveDispatcher().useOptimistic(passthrough, reducer);
      };
      exports.useReducer = function(reducer, initialArg, init2) {
        return resolveDispatcher().useReducer(reducer, initialArg, init2);
      };
      exports.useRef = function(initialValue) {
        return resolveDispatcher().useRef(initialValue);
      };
      exports.useState = function(initialState) {
        return resolveDispatcher().useState(initialState);
      };
      exports.useSyncExternalStore = function(subscribe, getSnapshot, getServerSnapshot) {
        return resolveDispatcher().useSyncExternalStore(
          subscribe,
          getSnapshot,
          getServerSnapshot
        );
      };
      exports.useTransition = function() {
        return resolveDispatcher().useTransition();
      };
      exports.version = "19.2.8";
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop(Error());
    })();
  }
});

// ../../../node_modules/.pnpm/react@19.2.8/node_modules/react/index.js
var require_react = __commonJS({
  "../../../node_modules/.pnpm/react@19.2.8/node_modules/react/index.js"(exports, module) {
    "use strict";
    if (process.env.NODE_ENV === "production") {
      module.exports = require_react_production();
    } else {
      module.exports = require_react_development();
    }
  }
});

// ../../../node_modules/.pnpm/use-sync-external-store@1.6.0_react@19.2.8/node_modules/use-sync-external-store/cjs/use-sync-external-store-shim.production.js
var require_use_sync_external_store_shim_production = __commonJS({
  "../../../node_modules/.pnpm/use-sync-external-store@1.6.0_react@19.2.8/node_modules/use-sync-external-store/cjs/use-sync-external-store-shim.production.js"(exports) {
    "use strict";
    var React3 = require_react();
    function is(x, y) {
      return x === y && (0 !== x || 1 / x === 1 / y) || x !== x && y !== y;
    }
    var objectIs = "function" === typeof Object.is ? Object.is : is;
    var useState2 = React3.useState;
    var useEffect2 = React3.useEffect;
    var useLayoutEffect = React3.useLayoutEffect;
    var useDebugValue = React3.useDebugValue;
    function useSyncExternalStore$2(subscribe, getSnapshot) {
      var value = getSnapshot(), _useState = useState2({ inst: { value, getSnapshot } }), inst = _useState[0].inst, forceUpdate = _useState[1];
      useLayoutEffect(
        function() {
          inst.value = value;
          inst.getSnapshot = getSnapshot;
          checkIfSnapshotChanged(inst) && forceUpdate({ inst });
        },
        [subscribe, value, getSnapshot]
      );
      useEffect2(
        function() {
          checkIfSnapshotChanged(inst) && forceUpdate({ inst });
          return subscribe(function() {
            checkIfSnapshotChanged(inst) && forceUpdate({ inst });
          });
        },
        [subscribe]
      );
      useDebugValue(value);
      return value;
    }
    function checkIfSnapshotChanged(inst) {
      var latestGetSnapshot = inst.getSnapshot;
      inst = inst.value;
      try {
        var nextValue = latestGetSnapshot();
        return !objectIs(inst, nextValue);
      } catch (error) {
        return true;
      }
    }
    function useSyncExternalStore$1(subscribe, getSnapshot) {
      return getSnapshot();
    }
    var shim = "undefined" === typeof window || "undefined" === typeof window.document || "undefined" === typeof window.document.createElement ? useSyncExternalStore$1 : useSyncExternalStore$2;
    exports.useSyncExternalStore = void 0 !== React3.useSyncExternalStore ? React3.useSyncExternalStore : shim;
  }
});

// ../../../node_modules/.pnpm/use-sync-external-store@1.6.0_react@19.2.8/node_modules/use-sync-external-store/cjs/use-sync-external-store-shim.development.js
var require_use_sync_external_store_shim_development = __commonJS({
  "../../../node_modules/.pnpm/use-sync-external-store@1.6.0_react@19.2.8/node_modules/use-sync-external-store/cjs/use-sync-external-store-shim.development.js"(exports) {
    "use strict";
    "production" !== process.env.NODE_ENV && (function() {
      function is(x, y) {
        return x === y && (0 !== x || 1 / x === 1 / y) || x !== x && y !== y;
      }
      function useSyncExternalStore$2(subscribe, getSnapshot) {
        didWarnOld18Alpha || void 0 === React3.startTransition || (didWarnOld18Alpha = true, console.error(
          "You are using an outdated, pre-release alpha of React 18 that does not support useSyncExternalStore. The use-sync-external-store shim will not work correctly. Upgrade to a newer pre-release."
        ));
        var value = getSnapshot();
        if (!didWarnUncachedGetSnapshot) {
          var cachedValue = getSnapshot();
          objectIs(value, cachedValue) || (console.error(
            "The result of getSnapshot should be cached to avoid an infinite loop"
          ), didWarnUncachedGetSnapshot = true);
        }
        cachedValue = useState2({
          inst: { value, getSnapshot }
        });
        var inst = cachedValue[0].inst, forceUpdate = cachedValue[1];
        useLayoutEffect(
          function() {
            inst.value = value;
            inst.getSnapshot = getSnapshot;
            checkIfSnapshotChanged(inst) && forceUpdate({ inst });
          },
          [subscribe, value, getSnapshot]
        );
        useEffect2(
          function() {
            checkIfSnapshotChanged(inst) && forceUpdate({ inst });
            return subscribe(function() {
              checkIfSnapshotChanged(inst) && forceUpdate({ inst });
            });
          },
          [subscribe]
        );
        useDebugValue(value);
        return value;
      }
      function checkIfSnapshotChanged(inst) {
        var latestGetSnapshot = inst.getSnapshot;
        inst = inst.value;
        try {
          var nextValue = latestGetSnapshot();
          return !objectIs(inst, nextValue);
        } catch (error) {
          return true;
        }
      }
      function useSyncExternalStore$1(subscribe, getSnapshot) {
        return getSnapshot();
      }
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStart(Error());
      var React3 = require_react(), objectIs = "function" === typeof Object.is ? Object.is : is, useState2 = React3.useState, useEffect2 = React3.useEffect, useLayoutEffect = React3.useLayoutEffect, useDebugValue = React3.useDebugValue, didWarnOld18Alpha = false, didWarnUncachedGetSnapshot = false, shim = "undefined" === typeof window || "undefined" === typeof window.document || "undefined" === typeof window.document.createElement ? useSyncExternalStore$1 : useSyncExternalStore$2;
      exports.useSyncExternalStore = void 0 !== React3.useSyncExternalStore ? React3.useSyncExternalStore : shim;
      "undefined" !== typeof __REACT_DEVTOOLS_GLOBAL_HOOK__ && "function" === typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop && __REACT_DEVTOOLS_GLOBAL_HOOK__.registerInternalModuleStop(Error());
    })();
  }
});

// ../../../node_modules/.pnpm/use-sync-external-store@1.6.0_react@19.2.8/node_modules/use-sync-external-store/shim/index.js
var require_shim = __commonJS({
  "../../../node_modules/.pnpm/use-sync-external-store@1.6.0_react@19.2.8/node_modules/use-sync-external-store/shim/index.js"(exports, module) {
    "use strict";
    if (process.env.NODE_ENV === "production") {
      module.exports = require_use_sync_external_store_shim_production();
    } else {
      module.exports = require_use_sync_external_store_shim_development();
    }
  }
});

// src/lib/battleBannerParser.ts
var SKILL_MARKER = "\u4F7F\u51FA\u4E86";
var SUMMON_MARKER = "\u53EC\u5524\u4E86";
var COUNTER_MARKER = "\u5E94\u5BF9";
var BANNER_MARKERS = [SKILL_MARKER, SUMMON_MARKER, "\u7279\u6027", "\u529B\u7AED", "\u9003\u8DD1", "\u6295\u964D"];
var STAR_PREFIX = /^\s*[★食☆*冷會ォ]\s*(\d+)/;
function isBannerText(raw) {
  if (!raw) return false;
  return BANNER_MARKERS.some((m) => raw.includes(m));
}
function parseBannerText(side, raw, sidePets, otherPets) {
  for (const line of splitLines(raw)) {
    const event = parseBannerLine(side, line, sidePets, otherPets);
    if (event.type !== "unknown" || !event.droppedAsNoise) return event;
  }
  return { type: "unknown", side, raw, droppedAsNoise: true };
}
function parseBannerLine(side, raw, sidePets, otherPets) {
  const text = normalize(raw);
  if (!text) return { type: "unknown", side, raw, droppedAsNoise: true };
  if (!BANNER_MARKERS.some((m) => text.includes(m))) {
    return { type: "unknown", side, raw, droppedAsNoise: true };
  }
  if (text.includes("\u5BF9\u624B") && (text.includes("\u9003\u8DD1") || text.includes("\u6295\u964D"))) {
    return { type: "surrender", side, raw };
  }
  const traitMatch = text.match(/^特性[:：]\s*(.+)$/);
  if (traitMatch) {
    const traitName = traitMatch[1].trim();
    return { type: "trait", side, raw, traitName: traitName || null };
  }
  const skillIdx = text.indexOf(SKILL_MARKER);
  if (skillIdx >= 0) {
    const before = text.slice(0, skillIdx).trim();
    const [star, rest] = stripStarPrefix(text.slice(skillIdx + SKILL_MARKER.length));
    const segs = rest.split("!").map((s) => s.trim().replace(/[。.]$/g, "")).filter((s) => s.length > 0);
    const isCounter = segs[0] === COUNTER_MARKER;
    const skillName = [...segs].reverse().find((s) => s !== COUNTER_MARKER) || null;
    return {
      type: "use_skill",
      side,
      raw,
      pet: resolvePet(before, sidePets, otherPets),
      star,
      skillName,
      isCounter
    };
  }
  const summonIdx = text.indexOf(SUMMON_MARKER);
  if (summonIdx >= 0) {
    const player = text.slice(0, summonIdx).trim();
    const petText = text.slice(summonIdx + SUMMON_MARKER.length).replace(/[!！。.]+$/g, "");
    return {
      type: "switch",
      side,
      raw,
      player: player || null,
      pet: resolvePet(petText, sidePets, otherPets)
    };
  }
  return { type: "unknown", side, raw, droppedAsNoise: false };
}
function resolvePet(nameText, sidePets, otherPets) {
  if (!nameText) return null;
  return resolveAmong(nameText, sidePets) ?? resolveAmong(nameText, otherPets);
}
function resolveAmong(nameText, pets) {
  let best = null;
  for (const pet of pets) {
    for (const name of pet.candidateNames) {
      const kind = matchScore(nameText, name);
      if (kind == null) continue;
      if (!best || kind > best.kind || kind === best.kind && name.length > best.nameLen) {
        best = { kind, nameLen: name.length, pet };
      }
    }
  }
  return best?.pet ?? null;
}
function matchScore(nameText, candidate) {
  if (!candidate.trim() || nameText.length < candidate.length) return null;
  if (nameText.endsWith(candidate)) return 2;
  if (candidate.length < 2) return null;
  return levenshteinAtMost1(nameText.slice(-candidate.length), candidate) ? 1 : null;
}
function levenshteinAtMost1(a, b) {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  if (long.length === short.length) {
    let diff = 0;
    for (let i2 = 0; i2 < short.length; i2++) {
      if (short[i2] !== long[i2] && ++diff > 1) return false;
    }
    return true;
  }
  let i = 0;
  let j = 0;
  let skip = 0;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i++;
      j++;
    } else {
      skip++;
      j++;
      if (skip > 1) return false;
    }
  }
  return true;
}
function stripStarPrefix(text) {
  const m = text.match(STAR_PREFIX);
  if (!m) return [null, text];
  const star = Number.parseInt(m[1], 10);
  return [Number.isFinite(star) ? star : null, text.slice(m[0].length)];
}
function splitLines(raw) {
  return raw.split(/\n|\r/).map((s) => s.trim()).filter((s) => s.length > 0);
}
function normalize(text) {
  return text.replace(/[\s\u00A0]+/g, " ").trim().replace(/！/g, "!").replace(/使便出了/g, SKILL_MARKER).replace(/便出了/g, SKILL_MARKER).replace(/召喚了/g, SUMMON_MARKER);
}

// src/lib/recognitionPreview.ts
var AVATAR_MATCH_MIN_CONFIDENCE = 0.75;
var AVATAR_MATCH_MAX_DISTANCE = Math.round((1 - AVATAR_MATCH_MIN_CONFIDENCE) * 64);

// src/lib/digitTemplates.ts
var DIGIT_TEMPLATE_H = 48;
var DigitMatcher = class {
  templates = [];
  /** 加载模板包（index: {"templateSize":48,"entries":[{label,w,h,offset,length}]}）。 */
  load(indexJson, binData) {
    const index2 = JSON.parse(indexJson);
    if (index2.templateSize !== DIGIT_TEMPLATE_H) {
      throw new Error(`digit templateSize mismatch: ${index2.templateSize} != ${DIGIT_TEMPLATE_H}`);
    }
    const templates = [];
    for (const e of index2.entries) {
      const end = e.offset + e.length;
      if (end > binData.length) {
        throw new Error(`digit '${e.label}' offset ${e.offset} + len ${e.length} > bin ${binData.length}`);
      }
      if (e.label.length === 0) throw new Error("empty label");
      const label = e.label.charCodeAt(0);
      if (label < 48 || label > 57) throw new Error(`digit label not ascii digit: ${e.label}`);
      if (e.h !== DIGIT_TEMPLATE_H) throw new Error(`digit '${e.label}' h=${e.h} != ${DIGIT_TEMPLATE_H}`);
      templates.push({ label: label - 48, w: e.w, h: e.h, gray: binData.slice(e.offset, end) });
    }
    this.templates = templates;
    return templates.length;
  }
  /**
   * 匹配单个数字图像块：trim 字形 bbox → 保比缩放至 48 高（字形不拉伸）→ 逐模板 NCC。
   * 返回 (label, ncc_score)；无模板/空块返回 null。
   */
  matchBlock(block, w, h) {
    if (this.templates.length === 0 || w === 0 || h === 0) return null;
    let maxV = 0;
    for (const v of block) if (v > maxV) maxV = v;
    const thr = Math.trunc(maxV * 0.45);
    const [bs, be, bt, bb] = trimBbox(block, w, h, 0, w, thr);
    const bw = be - bs;
    const bh = bb - bt;
    if (bw < 2 || bh < 2) return null;
    const inner = new Uint8Array(bw * bh);
    for (let y = bt; y < bb; y++) {
      inner.set(block.subarray(y * w + bs, y * w + be), (y - bt) * bw);
    }
    for (let i = 0; i < inner.length; i++) {
      inner[i] = inner[i] > thr ? 255 : 0;
    }
    const targetW = Math.min(96, Math.max(1, Math.trunc(bw * DIGIT_TEMPLATE_H / bh)));
    const resized = resizeBilinear(inner, bw, bh, targetW, DIGIT_TEMPLATE_H);
    let best = null;
    for (const t2 of this.templates) {
      const score = nccGray(resized, targetW, DIGIT_TEMPLATE_H, t2.gray, t2.w, t2.h);
      if (!best || score > best[1]) best = [t2.label, score];
    }
    return best;
  }
  /**
   * 匹配一行数字区域：垂直投影切块 → 逐块匹配 → (label, score) 平行序列；
   * `/` `%` 等非数字块自然低分被过滤（低于 minScore 丢弃）。
   */
  matchLineThreshold(gray, width, height, fgThresh, minScore) {
    const out = [];
    for (const [bs, be, bt, bb] of this.cutBlocks(gray, width, height, fgThresh)) {
      const bw = be - bs;
      const bh = bb - bt;
      if (bw === 0 || bh === 0) continue;
      const block = new Uint8Array(bw * bh);
      for (let y = bt; y < bb; y++) {
        block.set(gray.subarray(y * width + bs, y * width + be), (y - bt) * bw);
      }
      const hit = this.matchBlock(block, bw, bh);
      if (hit && hit[1] >= minScore) out.push(hit);
    }
    return out;
  }
  /** 同 matchLineThreshold，默认前景阈值 96 / 最低匹配分 0.30（Rust match_line 同参）。 */
  matchLine(gray, width, height) {
    return this.matchLineThreshold(gray, width, height, 96, 0.3);
  }
  /**
   * 数字行块切分：返回块 bbox (bs, be, bt, bb)。粗切（全空列）→ 窄谷细切；
   * 区域级边框行清洗（血条上下白色高光横贯行置 0）+ 外扩 2px 捞回背景上下文。
   */
  cutBlocks(gray, width, height, fgThresh) {
    if (width === 0 || height === 0 || gray.length < width * height) return [];
    const clean = gray.slice();
    for (let y = 0; y < height; y++) {
      let cnt = 0;
      const rowOff = y * width;
      for (let x = 0; x < width; x++) if (clean[rowOff + x] > fgThresh) cnt++;
      if (cnt * 4 >= width * 3) clean.fill(0, rowOff, rowOff + width);
    }
    const colCount = new Array(width).fill(0);
    for (let x = 0; x < width; x++) {
      let n = 0;
      for (let y = 0; y < height; y++) {
        if (clean[y * width + x] > fgThresh) n++;
      }
      colCount[x] = n;
    }
    let segments = coarseSegments(colCount, width);
    const valleyCount = Math.max(2, Math.trunc(height / 6));
    segments = refineValleys(colCount, segments, valleyCount);
    const out = [];
    for (const [s, e] of segments) {
      if (e <= s || e - s < 2) continue;
      const [bs0, be0, bt0, bb0] = trimBbox(clean, width, height, s, e, fgThresh);
      const bs = Math.max(0, bs0 - 2);
      const be = Math.min(width, be0 + 2);
      const bt = Math.max(0, bt0 - 2);
      const bb = Math.min(height, bb0 + 2);
      if (be > bs && bb > bt) out.push([bs, be, bt, bb]);
    }
    return out;
  }
};
function coarseSegments(colCount, width) {
  const segments = [];
  let segStart = null;
  let gap = 0;
  for (let x = 0; x < width; x++) {
    if (colCount[x] > 0) {
      if (segStart === null) segStart = x;
      gap = 0;
    } else if (segStart !== null) {
      gap += 1;
      if (gap >= 2) {
        segments.push([segStart, x - gap + 1]);
        segStart = null;
        gap = 0;
      }
    }
  }
  if (segStart !== null) segments.push([segStart, width]);
  return segments;
}
function refineValleys(colCount, segments, valleyCount) {
  const refined = [];
  for (const [s, e] of segments) {
    let x = s;
    let curStart = s;
    while (x < e) {
      if (colCount[x] <= valleyCount) {
        const vs = x;
        while (x < e && colCount[x] <= valleyCount) x += 1;
        const ve = x;
        if (ve - vs <= 5) {
          if (vs > curStart) refined.push([curStart, vs]);
          curStart = ve;
        }
      } else {
        x += 1;
      }
    }
    if (e > curStart) refined.push([curStart, e]);
  }
  return refined;
}
function trimBbox(gray, w, h, xs, xe, thresh) {
  let ys = h;
  let ye = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = xs; x < xe; x++) {
      if (gray[row + x] > thresh) {
        if (y < ys) ys = y;
        if (y + 1 > ye) ye = y + 1;
        break;
      }
    }
  }
  if (ye === 0) return [xs, xe, 0, 0];
  return [xs, xe, ys, ye];
}
function resizeBilinear(src, sw, sh, dw, dh) {
  if (sw === 0 || sh === 0 || dw === 0 || dh === 0) return new Uint8Array(0);
  const out = new Uint8Array(dw * dh);
  for (let dy = 0; dy < dh; dy++) {
    const fy = (dy + 0.5) * (sh / dh) - 0.5;
    const y0 = Math.min(sh - 1, Math.max(0, Math.floor(fy)));
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = fy - y0;
    for (let dx = 0; dx < dw; dx++) {
      const fx = (dx + 0.5) * (sw / dw) - 0.5;
      const x0 = Math.min(sw - 1, Math.max(0, Math.floor(fx)));
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = fx - x0;
      const v00 = src[y0 * sw + x0];
      const v01 = src[y0 * sw + x1];
      const v10 = src[y1 * sw + x0];
      const v11 = src[y1 * sw + x1];
      const v = v00 * (1 - wx) * (1 - wy) + v01 * wx * (1 - wy) + v10 * (1 - wx) * wy + v11 * wx * wy;
      out[dy * dw + dx] = Math.min(255, Math.max(0, Math.round(v)));
    }
  }
  return out;
}
function nccGray(a, aw, ah, b, bw, bh) {
  if (aw !== bw || ah !== bh || aw * ah === 0) {
    if (aw === 0 || ah === 0) return 0;
    const b2 = resizeBilinear(b, bw, bh, aw, ah);
    return nccGray(a, aw, ah, b2, aw, ah);
  }
  const n = aw * ah;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const u = a[i] - ma;
    const v = b[i] - mb;
    num += u * v;
    da += u * u;
    db += v * v;
  }
  const den = Math.sqrt(da * db);
  return den <= 1e-9 ? 0 : num / den;
}
function matchDigitLine(matcher, gray, w, h) {
  return matcher.matchLine(gray, w, h).map(([d]) => String.fromCharCode(48 + d)).join("");
}

// ../../../node_modules/.pnpm/i18next@26.4.0_typescript@5.9.3/node_modules/i18next/dist/esm/i18next.js
var isString = (obj) => typeof obj === "string";
var defer = () => {
  let res;
  let rej;
  const promise = new Promise((resolve, reject) => {
    res = resolve;
    rej = reject;
  });
  promise.resolve = res;
  promise.reject = rej;
  return promise;
};
var makeString = (object) => {
  if (object == null) return "";
  return String(object);
};
var copy = (a, s, t2) => {
  a.forEach((m) => {
    if (s[m]) t2[m] = s[m];
  });
};
var lastOfPathSeparatorRegExp = /###/g;
var cleanKey = (key) => key && key.includes("###") ? key.replace(lastOfPathSeparatorRegExp, ".") : key;
var canNotTraverseDeeper = (object) => !object || isString(object);
var getLastOfPath = (object, path2, Empty) => {
  const stack = !isString(path2) ? path2 : path2.split(".");
  let stackIndex = 0;
  while (stackIndex < stack.length - 1) {
    if (canNotTraverseDeeper(object)) return {};
    const key = cleanKey(stack[stackIndex]);
    if (!object[key] && Empty) object[key] = new Empty();
    if (Object.prototype.hasOwnProperty.call(object, key)) {
      object = object[key];
    } else {
      object = {};
    }
    ++stackIndex;
  }
  if (canNotTraverseDeeper(object)) return {};
  return {
    obj: object,
    k: cleanKey(stack[stackIndex])
  };
};
var setPath = (object, path2, newValue) => {
  const {
    obj,
    k
  } = getLastOfPath(object, path2, Object);
  if (obj !== void 0 || path2.length === 1) {
    obj[k] = newValue;
    return;
  }
  let e = path2[path2.length - 1];
  let p = path2.slice(0, path2.length - 1);
  let last = getLastOfPath(object, p, Object);
  while (last.obj === void 0 && p.length) {
    e = `${p[p.length - 1]}.${e}`;
    p = p.slice(0, p.length - 1);
    last = getLastOfPath(object, p, Object);
    if (last?.obj && typeof last.obj[`${last.k}.${e}`] !== "undefined") {
      last.obj = void 0;
    }
  }
  last.obj[`${last.k}.${e}`] = newValue;
};
var pushPath = (object, path2, newValue, concat) => {
  const {
    obj,
    k
  } = getLastOfPath(object, path2, Object);
  obj[k] = obj[k] || [];
  obj[k].push(newValue);
};
var getPath = (object, path2) => {
  const {
    obj,
    k
  } = getLastOfPath(object, path2);
  if (!obj) return void 0;
  if (!Object.prototype.hasOwnProperty.call(obj, k)) return void 0;
  return obj[k];
};
var getPathWithDefaults = (data, defaultData, key) => {
  const value = getPath(data, key);
  if (value !== void 0) {
    return value;
  }
  return getPath(defaultData, key);
};
var deepExtend = (target, source, overwrite) => {
  for (const prop in source) {
    if (prop !== "__proto__" && prop !== "constructor") {
      if (Object.prototype.hasOwnProperty.call(target, prop)) {
        if (isString(target[prop]) || target[prop] instanceof String || isString(source[prop]) || source[prop] instanceof String) {
          if (overwrite) target[prop] = source[prop];
        } else {
          deepExtend(target[prop], source[prop], overwrite);
        }
      } else {
        target[prop] = source[prop];
      }
    }
  }
  return target;
};
var regexEscape = (str) => str.replace(/[\-\[\]\/\{\}\(\)\*\+\?\.\\\^\$\|]/g, "\\$&");
var _entityMap = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "/": "&#x2F;"
};
var escape = (data) => {
  if (isString(data)) {
    return data.replace(/[&<>"'\/]/g, (s) => _entityMap[s]);
  }
  return data;
};
var RegExpCache = class {
  constructor(capacity) {
    this.capacity = capacity;
    this.regExpMap = /* @__PURE__ */ new Map();
    this.regExpQueue = [];
  }
  getRegExp(pattern) {
    const regExpFromCache = this.regExpMap.get(pattern);
    if (regExpFromCache !== void 0) {
      return regExpFromCache;
    }
    const regExpNew = new RegExp(pattern);
    if (this.regExpQueue.length === this.capacity) {
      this.regExpMap.delete(this.regExpQueue.shift());
    }
    this.regExpMap.set(pattern, regExpNew);
    this.regExpQueue.push(pattern);
    return regExpNew;
  }
};
var chars = [" ", ",", "?", "!", ";"];
var looksLikeObjectPathRegExpCache = new RegExpCache(20);
var looksLikeObjectPath = (key, nsSeparator, keySeparator) => {
  nsSeparator = nsSeparator || "";
  keySeparator = keySeparator || "";
  const possibleChars = chars.filter((c) => !nsSeparator.includes(c) && !keySeparator.includes(c));
  if (possibleChars.length === 0) return true;
  const r = looksLikeObjectPathRegExpCache.getRegExp(`(${possibleChars.map((c) => c === "?" ? "\\?" : c).join("|")})`);
  let matched = !r.test(key);
  if (!matched) {
    const ki = key.indexOf(keySeparator);
    if (ki > 0 && !r.test(key.substring(0, ki))) {
      matched = true;
    }
  }
  return matched;
};
var deepFind = (obj, path2, keySeparator = ".") => {
  if (!obj) return void 0;
  if (obj[path2]) {
    if (!Object.prototype.hasOwnProperty.call(obj, path2)) return void 0;
    return obj[path2];
  }
  const tokens = path2.split(keySeparator);
  let current = obj;
  for (let i = 0; i < tokens.length; ) {
    if (!current || typeof current !== "object") {
      return void 0;
    }
    let next;
    let nextPath = "";
    for (let j = i; j < tokens.length; ++j) {
      if (j !== i) {
        nextPath += keySeparator;
      }
      nextPath += tokens[j];
      next = current[nextPath];
      if (next !== void 0) {
        if (["string", "number", "boolean"].includes(typeof next) && j < tokens.length - 1) {
          continue;
        }
        i += j - i + 1;
        break;
      }
    }
    current = next;
  }
  return current;
};
var getCleanedCode = (code) => code?.replace(/_/g, "-");
var consoleLogger = {
  type: "logger",
  log(args) {
    this.output("log", args);
  },
  warn(args) {
    this.output("warn", args);
  },
  error(args) {
    this.output("error", args);
  },
  output(type, args) {
    console?.[type]?.apply?.(console, args);
  }
};
var Logger = class _Logger {
  constructor(concreteLogger, options = {}) {
    this.init(concreteLogger, options);
  }
  init(concreteLogger, options = {}) {
    this.prefix = options.prefix || "i18next:";
    this.logger = concreteLogger || consoleLogger;
    this.options = options;
    this.debug = options.debug;
  }
  log(...args) {
    return this.forward(args, "log", "", true);
  }
  warn(...args) {
    return this.forward(args, "warn", "", true);
  }
  error(...args) {
    return this.forward(args, "error", "");
  }
  deprecate(...args) {
    return this.forward(args, "warn", "WARNING DEPRECATED: ", true);
  }
  forward(args, lvl, prefix, debugOnly) {
    if (debugOnly && !this.debug) return null;
    args = args.map((a) => isString(a) ? a.replace(/[\r\n\x00-\x1F\x7F]/g, " ") : a);
    if (isString(args[0])) args[0] = `${prefix}${this.prefix} ${args[0]}`;
    return this.logger[lvl](args);
  }
  create(moduleName) {
    return new _Logger(this.logger, {
      ...{
        prefix: `${this.prefix}:${moduleName}:`
      },
      ...this.options
    });
  }
  clone(options) {
    options = options || this.options;
    options.prefix = options.prefix || this.prefix;
    return new _Logger(this.logger, options);
  }
};
var baseLogger = new Logger();
var EventEmitter = class {
  constructor() {
    this.observers = {};
  }
  on(events, listener) {
    events.split(" ").forEach((event) => {
      if (!this.observers[event]) this.observers[event] = /* @__PURE__ */ new Map();
      const numListeners = this.observers[event].get(listener) || 0;
      this.observers[event].set(listener, numListeners + 1);
    });
    return this;
  }
  off(event, listener) {
    if (!this.observers[event]) return;
    if (!listener) {
      delete this.observers[event];
      return;
    }
    this.observers[event].delete(listener);
  }
  once(event, listener) {
    const wrapper = (...args) => {
      listener(...args);
      this.off(event, wrapper);
    };
    this.on(event, wrapper);
    return this;
  }
  emit(event, ...args) {
    if (this.observers[event]) {
      const cloned = Array.from(this.observers[event].entries());
      cloned.forEach(([observer, numTimesAdded]) => {
        for (let i = 0; i < numTimesAdded; i++) {
          observer(...args);
        }
      });
    }
    if (this.observers["*"]) {
      const cloned = Array.from(this.observers["*"].entries());
      cloned.forEach(([observer, numTimesAdded]) => {
        for (let i = 0; i < numTimesAdded; i++) {
          observer(event, ...args);
        }
      });
    }
  }
};
var ResourceStore = class extends EventEmitter {
  constructor(data, options = {
    ns: ["translation"],
    defaultNS: "translation"
  }) {
    super();
    this.data = data || {};
    this.options = options;
    if (this.options.keySeparator === void 0) {
      this.options.keySeparator = ".";
    }
    if (this.options.ignoreJSONStructure === void 0) {
      this.options.ignoreJSONStructure = true;
    }
  }
  addNamespaces(ns) {
    if (!this.options.ns.includes(ns)) {
      this.options.ns.push(ns);
    }
  }
  removeNamespaces(ns) {
    const index2 = this.options.ns.indexOf(ns);
    if (index2 > -1) {
      this.options.ns.splice(index2, 1);
    }
  }
  getResource(lng, ns, key, options = {}) {
    const keySeparator = options.keySeparator !== void 0 ? options.keySeparator : this.options.keySeparator;
    const ignoreJSONStructure = options.ignoreJSONStructure !== void 0 ? options.ignoreJSONStructure : this.options.ignoreJSONStructure;
    let path2;
    if (lng.includes(".")) {
      path2 = lng.split(".");
    } else {
      path2 = [lng, ns];
      if (key) {
        if (Array.isArray(key)) {
          path2.push(...key);
        } else if (isString(key) && keySeparator) {
          path2.push(...key.split(keySeparator));
        } else {
          path2.push(key);
        }
      }
    }
    const result = getPath(this.data, path2);
    if (!result && !ns && !key && lng.includes(".")) {
      lng = path2[0];
      ns = path2[1];
      key = path2.slice(2).join(".");
    }
    if (result || !ignoreJSONStructure || !isString(key)) return result;
    return deepFind(this.data?.[lng]?.[ns], key, keySeparator);
  }
  addResource(lng, ns, key, value, options = {
    silent: false
  }) {
    const keySeparator = options.keySeparator !== void 0 ? options.keySeparator : this.options.keySeparator;
    let path2 = [lng, ns];
    if (key) path2 = path2.concat(keySeparator ? key.split(keySeparator) : key);
    if (lng.includes(".")) {
      path2 = lng.split(".");
      value = ns;
      ns = path2[1];
    }
    this.addNamespaces(ns);
    setPath(this.data, path2, value);
    if (!options.silent) this.emit("added", lng, ns, key, value);
  }
  addResources(lng, ns, resources, options = {
    silent: false
  }) {
    for (const m in resources) {
      if (isString(resources[m]) || Array.isArray(resources[m])) this.addResource(lng, ns, m, resources[m], {
        silent: true
      });
    }
    if (!options.silent) this.emit("added", lng, ns, resources);
  }
  addResourceBundle(lng, ns, resources, deep, overwrite, options = {
    silent: false,
    skipCopy: false
  }) {
    let path2 = [lng, ns];
    if (lng.includes(".")) {
      path2 = lng.split(".");
      deep = resources;
      resources = ns;
      ns = path2[1];
    }
    this.addNamespaces(ns);
    let pack = getPath(this.data, path2) || {};
    if (!options.skipCopy) resources = JSON.parse(JSON.stringify(resources));
    if (deep) {
      deepExtend(pack, resources, overwrite);
    } else {
      pack = {
        ...pack,
        ...resources
      };
    }
    setPath(this.data, path2, pack);
    if (!options.silent) this.emit("added", lng, ns, resources);
  }
  removeResourceBundle(lng, ns) {
    if (this.hasResourceBundle(lng, ns)) {
      delete this.data[lng][ns];
    }
    this.removeNamespaces(ns);
    this.emit("removed", lng, ns);
  }
  hasResourceBundle(lng, ns) {
    return this.getResource(lng, ns) !== void 0;
  }
  getResourceBundle(lng, ns) {
    if (!ns) ns = this.options.defaultNS;
    return this.getResource(lng, ns);
  }
  getDataByLanguage(lng) {
    return this.data[lng];
  }
  hasLanguageSomeTranslations(lng) {
    const data = this.getDataByLanguage(lng);
    const n = data && Object.keys(data) || [];
    return !!n.find((v) => data[v] && Object.keys(data[v]).length > 0);
  }
  toJSON() {
    return this.data;
  }
};
var postProcessor = {
  processors: {},
  addPostProcessor(module) {
    this.processors[module.name] = module;
  },
  handle(processors, value, key, options, translator) {
    processors.forEach((processor) => {
      value = this.processors[processor]?.process(value, key, options, translator) ?? value;
    });
    return value;
  }
};
var PATH_KEY = Symbol("i18next/PATH_KEY");
function createProxy() {
  const state = [];
  const handler = /* @__PURE__ */ Object.create(null);
  let proxy;
  handler.get = (target, key) => {
    proxy?.revoke?.();
    if (key === PATH_KEY) return state;
    state.push(key);
    proxy = Proxy.revocable(target, handler);
    return proxy.proxy;
  };
  return Proxy.revocable(/* @__PURE__ */ Object.create(null), handler).proxy;
}
function keysFromSelector(selector, opts) {
  const {
    [PATH_KEY]: path2
  } = selector(createProxy());
  const keySeparator = opts?.keySeparator ?? ".";
  const nsSeparator = opts?.nsSeparator ?? ":";
  const strict = opts?.enableSelector === "strict";
  if (path2.length > 1 && nsSeparator) {
    const ns = opts?.ns;
    const nsList = strict ? Array.isArray(ns) ? ns : ns ? [ns] : null : Array.isArray(ns) ? ns : null;
    if (nsList) {
      const candidates = strict ? nsList : nsList.length > 1 ? nsList.slice(1) : [];
      if (candidates.includes(path2[0])) {
        return `${path2[0]}${nsSeparator}${path2.slice(1).join(keySeparator)}`;
      }
    }
  }
  return path2.join(keySeparator);
}
var shouldHandleAsObject = (res) => !isString(res) && typeof res !== "boolean" && typeof res !== "number";
var Translator = class _Translator extends EventEmitter {
  constructor(services, options = {}) {
    super();
    copy(["resourceStore", "languageUtils", "pluralResolver", "interpolator", "backendConnector", "i18nFormat", "utils"], services, this);
    this.options = options;
    if (this.options.keySeparator === void 0) {
      this.options.keySeparator = ".";
    }
    this.logger = baseLogger.create("translator");
    this.checkedLoadedFor = {};
  }
  changeLanguage(lng) {
    if (lng) this.language = lng;
  }
  exists(key, o = {
    interpolation: {}
  }) {
    const opt = {
      ...o
    };
    if (key == null) return false;
    const resolved = this.resolve(key, opt);
    if (resolved?.res === void 0) return false;
    const isObject2 = shouldHandleAsObject(resolved.res);
    if (opt.returnObjects === false && isObject2) {
      return false;
    }
    return true;
  }
  extractFromKey(key, opt) {
    let nsSeparator = opt.nsSeparator !== void 0 ? opt.nsSeparator : this.options.nsSeparator;
    if (nsSeparator === void 0) nsSeparator = ":";
    const keySeparator = opt.keySeparator !== void 0 ? opt.keySeparator : this.options.keySeparator;
    let namespaces = opt.ns || this.options.defaultNS || [];
    const wouldCheckForNsInKey = nsSeparator && key.includes(nsSeparator);
    const seemsNaturalLanguage = !this.options.userDefinedKeySeparator && !opt.keySeparator && !this.options.userDefinedNsSeparator && !opt.nsSeparator && !looksLikeObjectPath(key, nsSeparator, keySeparator);
    if (wouldCheckForNsInKey && !seemsNaturalLanguage) {
      const m = key.match(this.interpolator.nestingRegexp);
      if (m && m.length > 0) {
        return {
          key,
          namespaces: isString(namespaces) ? [namespaces] : namespaces
        };
      }
      const parts = key.split(nsSeparator);
      if (nsSeparator !== keySeparator || nsSeparator === keySeparator && this.options.ns.includes(parts[0])) namespaces = parts.shift();
      key = parts.join(keySeparator);
    }
    return {
      key,
      namespaces: isString(namespaces) ? [namespaces] : namespaces
    };
  }
  translate(keys, o, lastKey) {
    let opt = typeof o === "object" ? {
      ...o
    } : o;
    if (typeof opt !== "object" && this.options.overloadTranslationOptionHandler) {
      opt = this.options.overloadTranslationOptionHandler(arguments);
    }
    if (typeof opt === "object") opt = {
      ...opt
    };
    if (!opt) opt = {};
    if (keys == null) return "";
    if (typeof keys === "function") keys = keysFromSelector(keys, {
      ...this.options,
      ...opt
    });
    if (!Array.isArray(keys)) keys = [String(keys)];
    keys = keys.map((k) => typeof k === "function" ? keysFromSelector(k, {
      ...this.options,
      ...opt
    }) : String(k));
    const returnDetails = opt.returnDetails !== void 0 ? opt.returnDetails : this.options.returnDetails;
    const keySeparator = opt.keySeparator !== void 0 ? opt.keySeparator : this.options.keySeparator;
    const {
      key,
      namespaces
    } = this.extractFromKey(keys[keys.length - 1], opt);
    const namespace = namespaces[namespaces.length - 1];
    let nsSeparator = opt.nsSeparator !== void 0 ? opt.nsSeparator : this.options.nsSeparator;
    if (nsSeparator === void 0) nsSeparator = ":";
    const lng = opt.lng || this.language;
    const appendNamespaceToCIMode = opt.appendNamespaceToCIMode || this.options.appendNamespaceToCIMode;
    if (lng?.toLowerCase() === "cimode") {
      if (appendNamespaceToCIMode) {
        if (returnDetails) {
          return {
            res: `${namespace}${nsSeparator}${key}`,
            usedKey: key,
            exactUsedKey: key,
            usedLng: lng,
            usedNS: namespace,
            usedParams: this.getUsedParamsDetails(opt)
          };
        }
        return `${namespace}${nsSeparator}${key}`;
      }
      if (returnDetails) {
        return {
          res: key,
          usedKey: key,
          exactUsedKey: key,
          usedLng: lng,
          usedNS: namespace,
          usedParams: this.getUsedParamsDetails(opt)
        };
      }
      return key;
    }
    const resolved = this.resolve(keys, opt);
    let res = resolved?.res;
    const resUsedKey = resolved?.usedKey || key;
    const resExactUsedKey = resolved?.exactUsedKey || key;
    const noObject = ["[object Number]", "[object Function]", "[object RegExp]"];
    const joinArrays = opt.joinArrays !== void 0 ? opt.joinArrays : this.options.joinArrays;
    const handleAsObjectInI18nFormat = !this.i18nFormat || this.i18nFormat.handleAsObject;
    const needsPluralHandling = opt.count !== void 0 && !isString(opt.count);
    const hasDefaultValue = _Translator.hasDefaultValue(opt);
    const defaultValueSuffix = needsPluralHandling ? this.pluralResolver.getSuffix(lng, opt.count, opt) : "";
    const defaultValueSuffixOrdinalFallback = opt.ordinal && needsPluralHandling ? this.pluralResolver.getSuffix(lng, opt.count, {
      ordinal: false
    }) : "";
    const needsZeroSuffixLookup = needsPluralHandling && !opt.ordinal && opt.count === 0;
    const defaultValue = needsZeroSuffixLookup && opt[`defaultValue${this.options.pluralSeparator}zero`] || opt[`defaultValue${defaultValueSuffix}`] || opt[`defaultValue${defaultValueSuffixOrdinalFallback}`] || opt.defaultValue;
    let resForObjHndl = res;
    if (handleAsObjectInI18nFormat && !res && hasDefaultValue) {
      resForObjHndl = defaultValue;
    }
    const handleAsObject = shouldHandleAsObject(resForObjHndl);
    const resType = Object.prototype.toString.apply(resForObjHndl);
    if (handleAsObjectInI18nFormat && resForObjHndl && handleAsObject && !noObject.includes(resType) && !(isString(joinArrays) && Array.isArray(resForObjHndl))) {
      if (!opt.returnObjects && !this.options.returnObjects) {
        if (!this.options.returnedObjectHandler) {
          this.logger.warn("accessing an object - but returnObjects options is not enabled!");
        }
        const r = this.options.returnedObjectHandler ? this.options.returnedObjectHandler(resUsedKey, resForObjHndl, {
          ...opt,
          ns: namespaces
        }) : `key '${key} (${this.language})' returned an object instead of string.`;
        if (returnDetails) {
          resolved.res = r;
          resolved.usedParams = this.getUsedParamsDetails(opt);
          return resolved;
        }
        return r;
      }
      if (keySeparator) {
        const resTypeIsArray = Array.isArray(resForObjHndl);
        const copy2 = resTypeIsArray ? [] : {};
        const newKeyToUse = resTypeIsArray ? resExactUsedKey : resUsedKey;
        for (const m in resForObjHndl) {
          if (Object.prototype.hasOwnProperty.call(resForObjHndl, m)) {
            const deepKey = `${newKeyToUse}${keySeparator}${m}`;
            if (hasDefaultValue && !res) {
              copy2[m] = this.translate(deepKey, {
                ...opt,
                defaultValue: shouldHandleAsObject(defaultValue) ? defaultValue[m] : void 0,
                ...{
                  joinArrays: false,
                  ns: namespaces
                }
              });
            } else {
              copy2[m] = this.translate(deepKey, {
                ...opt,
                ...{
                  joinArrays: false,
                  ns: namespaces
                }
              });
            }
            if (copy2[m] === deepKey) copy2[m] = resForObjHndl[m];
          }
        }
        res = copy2;
      }
    } else if (handleAsObjectInI18nFormat && isString(joinArrays) && Array.isArray(res)) {
      res = res.join(joinArrays);
      if (res) res = this.extendTranslation(res, keys, opt, lastKey);
    } else {
      let usedDefault = false;
      let usedKey = false;
      if (!this.isValidLookup(res) && hasDefaultValue) {
        usedDefault = true;
        res = defaultValue;
      }
      if (!this.isValidLookup(res)) {
        usedKey = true;
        res = key;
      }
      const missingKeyNoValueFallbackToKey = opt.missingKeyNoValueFallbackToKey || this.options.missingKeyNoValueFallbackToKey;
      const resForMissing = missingKeyNoValueFallbackToKey && usedKey ? void 0 : res;
      const updateMissing = hasDefaultValue && defaultValue !== res && this.options.updateMissing;
      if (usedKey || usedDefault || updateMissing) {
        this.logger.log(updateMissing ? "updateKey" : "missingKey", lng, namespace, needsPluralHandling && !updateMissing ? `${key}${this.pluralResolver.getSuffix(lng, opt.count, opt)}` : key, updateMissing ? defaultValue : res);
        if (keySeparator) {
          const fk = this.resolve(key, {
            ...opt,
            keySeparator: false
          });
          if (fk && fk.res) this.logger.warn("Seems the loaded translations were in flat JSON format instead of nested. Either set keySeparator: false on init or make sure your translations are published in nested format.");
        }
        let lngs = [];
        const fallbackLngs = this.languageUtils.getFallbackCodes(this.options.fallbackLng, opt.lng || this.language);
        if (this.options.saveMissingTo === "fallback" && fallbackLngs && fallbackLngs[0]) {
          for (let i = 0; i < fallbackLngs.length; i++) {
            lngs.push(fallbackLngs[i]);
          }
        } else if (this.options.saveMissingTo === "all") {
          lngs = this.languageUtils.toResolveHierarchy(opt.lng || this.language);
        } else {
          lngs.push(opt.lng || this.language);
        }
        const send = (l, k, specificDefaultValue) => {
          const defaultForMissing = hasDefaultValue && specificDefaultValue !== res ? specificDefaultValue : resForMissing;
          if (this.options.missingKeyHandler) {
            this.options.missingKeyHandler(l, namespace, k, defaultForMissing, updateMissing, opt);
          } else if (this.backendConnector?.saveMissing) {
            this.backendConnector.saveMissing(l, namespace, k, defaultForMissing, updateMissing, opt);
          }
          this.emit("missingKey", l, namespace, k, res);
        };
        if (this.options.saveMissing) {
          if (this.options.saveMissingPlurals && needsPluralHandling) {
            lngs.forEach((language) => {
              const suffixes = this.pluralResolver.getSuffixes(language, opt);
              if (needsZeroSuffixLookup && opt[`defaultValue${this.options.pluralSeparator}zero`] && !suffixes.includes(`${this.options.pluralSeparator}zero`)) {
                suffixes.push(`${this.options.pluralSeparator}zero`);
              }
              suffixes.forEach((suffix) => {
                send([language], key + suffix, opt[`defaultValue${suffix}`] || defaultValue);
              });
            });
          } else {
            send(lngs, key, defaultValue);
          }
        }
      }
      res = this.extendTranslation(res, keys, opt, resolved, lastKey);
      if (usedKey && res === key && this.options.appendNamespaceToMissingKey) {
        res = `${namespace}${nsSeparator}${key}`;
      }
      if ((usedKey || usedDefault) && this.options.parseMissingKeyHandler) {
        res = this.options.parseMissingKeyHandler(this.options.appendNamespaceToMissingKey ? `${namespace}${nsSeparator}${key}` : key, usedDefault ? res : void 0, opt);
      }
    }
    if (returnDetails) {
      resolved.res = res;
      resolved.usedParams = this.getUsedParamsDetails(opt);
      return resolved;
    }
    return res;
  }
  extendTranslation(res, key, opt, resolved, lastKey) {
    if (this.i18nFormat?.parse) {
      res = this.i18nFormat.parse(res, {
        ...this.options.interpolation.defaultVariables,
        ...opt
      }, opt.lng || this.language || resolved.usedLng, resolved.usedNS, resolved.usedKey, {
        resolved
      });
    } else if (!opt.skipInterpolation) {
      if (opt.interpolation) this.interpolator.init({
        ...opt,
        ...{
          interpolation: {
            ...this.options.interpolation,
            ...opt.interpolation
          }
        }
      });
      const skipOnVariables = isString(res) && (opt?.interpolation?.skipOnVariables !== void 0 ? opt.interpolation.skipOnVariables : this.options.interpolation.skipOnVariables);
      let nestBef;
      if (skipOnVariables) {
        const nb = res.match(this.interpolator.nestingRegexp);
        nestBef = nb && nb.length;
      }
      let data = opt.replace && !isString(opt.replace) ? opt.replace : opt;
      if (this.options.interpolation.defaultVariables) data = {
        ...this.options.interpolation.defaultVariables,
        ...data
      };
      res = this.interpolator.interpolate(res, data, opt.lng || this.language || resolved.usedLng, opt);
      if (skipOnVariables) {
        const na = res.match(this.interpolator.nestingRegexp);
        const nestAft = na && na.length;
        if (nestBef < nestAft) opt.nest = false;
      }
      if (!opt.lng && resolved && resolved.res) opt.lng = this.language || resolved.usedLng;
      if (opt.nest !== false) res = this.interpolator.nest(res, (...args) => {
        if (lastKey?.[0] === args[0] && !opt.context) {
          this.logger.warn(`It seems you are nesting recursively key: ${args[0]} in key: ${key[0]}`);
          return null;
        }
        return this.translate(...args, key);
      }, opt);
      if (opt.interpolation) this.interpolator.reset();
    }
    const postProcess = opt.postProcess || this.options.postProcess;
    const postProcessorNames = isString(postProcess) ? [postProcess] : postProcess;
    if (res != null && postProcessorNames?.length && opt.applyPostProcessor !== false) {
      res = postProcessor.handle(postProcessorNames, res, key, this.options && this.options.postProcessPassResolved ? {
        i18nResolved: {
          ...resolved,
          usedParams: this.getUsedParamsDetails(opt)
        },
        ...opt
      } : opt, this);
    }
    return res;
  }
  resolve(keys, opt = {}) {
    let found;
    let usedKey;
    let exactUsedKey;
    let usedLng;
    let usedNS;
    if (isString(keys)) keys = [keys];
    if (Array.isArray(keys)) keys = keys.map((k) => typeof k === "function" ? keysFromSelector(k, {
      ...this.options,
      ...opt
    }) : k);
    keys.forEach((k) => {
      if (this.isValidLookup(found)) return;
      const extracted = this.extractFromKey(k, opt);
      const key = extracted.key;
      usedKey = key;
      let namespaces = extracted.namespaces;
      if (this.options.fallbackNS) namespaces = namespaces.concat(this.options.fallbackNS);
      const needsPluralHandling = opt.count !== void 0 && !isString(opt.count);
      const needsZeroSuffixLookup = needsPluralHandling && !opt.ordinal && opt.count === 0;
      const needsContextHandling = opt.context !== void 0 && (isString(opt.context) || typeof opt.context === "number") && opt.context !== "";
      const codes = opt.lngs ? opt.lngs : this.languageUtils.toResolveHierarchy(opt.lng || this.language, opt.fallbackLng);
      namespaces.forEach((ns) => {
        if (this.isValidLookup(found)) return;
        usedNS = ns;
        if (!this.checkedLoadedFor[`${codes[0]}-${ns}`] && this.utils?.hasLoadedNamespace && !this.utils?.hasLoadedNamespace(usedNS)) {
          this.checkedLoadedFor[`${codes[0]}-${ns}`] = true;
          this.logger.warn(`key "${usedKey}" for languages "${codes.join(", ")}" won't get resolved as namespace "${usedNS}" was not yet loaded`, "This means something IS WRONG in your setup. You access the t function before i18next.init / i18next.loadNamespace / i18next.changeLanguage was done. Wait for the callback or Promise to resolve before accessing it!!!");
        }
        codes.forEach((code) => {
          if (this.isValidLookup(found)) return;
          usedLng = code;
          const finalKeys = [key];
          if (this.i18nFormat?.addLookupKeys) {
            this.i18nFormat.addLookupKeys(finalKeys, key, code, ns, opt);
          } else {
            let pluralSuffix;
            if (needsPluralHandling) pluralSuffix = this.pluralResolver.getSuffix(code, opt.count, opt);
            const zeroSuffix = `${this.options.pluralSeparator}zero`;
            const ordinalPrefix = `${this.options.pluralSeparator}ordinal${this.options.pluralSeparator}`;
            if (needsPluralHandling) {
              if (opt.ordinal && pluralSuffix.startsWith(ordinalPrefix)) {
                finalKeys.push(key + pluralSuffix.replace(ordinalPrefix, this.options.pluralSeparator));
              }
              finalKeys.push(key + pluralSuffix);
              if (needsZeroSuffixLookup) {
                finalKeys.push(key + zeroSuffix);
              }
            }
            if (needsContextHandling) {
              const contextKey = `${key}${this.options.contextSeparator || "_"}${opt.context}`;
              finalKeys.push(contextKey);
              if (needsPluralHandling) {
                if (opt.ordinal && pluralSuffix.startsWith(ordinalPrefix)) {
                  finalKeys.push(contextKey + pluralSuffix.replace(ordinalPrefix, this.options.pluralSeparator));
                }
                finalKeys.push(contextKey + pluralSuffix);
                if (needsZeroSuffixLookup) {
                  finalKeys.push(contextKey + zeroSuffix);
                }
              }
            }
          }
          let possibleKey;
          while (possibleKey = finalKeys.pop()) {
            if (!this.isValidLookup(found)) {
              exactUsedKey = possibleKey;
              found = this.getResource(code, ns, possibleKey, opt);
            }
          }
        });
      });
    });
    return {
      res: found,
      usedKey,
      exactUsedKey,
      usedLng,
      usedNS
    };
  }
  isValidLookup(res) {
    return res !== void 0 && !(!this.options.returnNull && res === null) && !(!this.options.returnEmptyString && res === "");
  }
  getResource(code, ns, key, options = {}) {
    if (this.i18nFormat?.getResource) return this.i18nFormat.getResource(code, ns, key, options);
    return this.resourceStore.getResource(code, ns, key, options);
  }
  getUsedParamsDetails(options = {}) {
    const optionsKeys = ["defaultValue", "ordinal", "context", "replace", "lng", "lngs", "fallbackLng", "ns", "keySeparator", "nsSeparator", "returnObjects", "returnDetails", "joinArrays", "postProcess", "interpolation"];
    const useOptionsReplaceForData = options.replace && !isString(options.replace);
    let data = useOptionsReplaceForData ? options.replace : options;
    if (useOptionsReplaceForData && typeof options.count !== "undefined") {
      data = {
        ...data,
        count: options.count
      };
    }
    if (this.options.interpolation.defaultVariables) {
      data = {
        ...this.options.interpolation.defaultVariables,
        ...data
      };
    }
    if (!useOptionsReplaceForData) {
      data = {
        ...data
      };
      for (const key of optionsKeys) {
        delete data[key];
      }
    }
    return data;
  }
  static hasDefaultValue(options) {
    const prefix = "defaultValue";
    for (const option in options) {
      if (Object.prototype.hasOwnProperty.call(options, option) && option.startsWith(prefix) && void 0 !== options[option]) {
        return true;
      }
    }
    return false;
  }
};
var LanguageUtil = class {
  constructor(options) {
    this.options = options;
    this.supportedLngs = this.options.supportedLngs || false;
    this.logger = baseLogger.create("languageUtils");
    this.resolveHierarchyCache = {};
  }
  clearCache() {
    this.resolveHierarchyCache = {};
  }
  getScriptPartFromCode(code) {
    code = getCleanedCode(code);
    if (!code || !code.includes("-")) return null;
    const p = code.split("-");
    if (p.length === 2) return null;
    p.pop();
    if (p[p.length - 1].toLowerCase() === "x") return null;
    return this.formatLanguageCode(p.join("-"));
  }
  getLanguagePartFromCode(code) {
    code = getCleanedCode(code);
    if (!code || !code.includes("-")) return code;
    const p = code.split("-");
    return this.formatLanguageCode(p[0]);
  }
  formatLanguageCode(code) {
    if (isString(code) && code.includes("-")) {
      let formattedCode;
      try {
        formattedCode = Intl.getCanonicalLocales(code)[0];
      } catch (e) {
      }
      if (formattedCode && this.options.lowerCaseLng) {
        formattedCode = formattedCode.toLowerCase();
      }
      if (formattedCode) return formattedCode;
      if (this.options.lowerCaseLng) {
        return code.toLowerCase();
      }
      return code;
    }
    return this.options.cleanCode || this.options.lowerCaseLng ? code.toLowerCase() : code;
  }
  isSupportedCode(code) {
    if (this.options.load === "languageOnly" || this.options.nonExplicitSupportedLngs) {
      code = this.getLanguagePartFromCode(code);
    }
    return !this.supportedLngs || !this.supportedLngs.length || this.supportedLngs.includes(code);
  }
  getBestMatchFromCodes(codes) {
    if (!codes) return null;
    let found;
    codes.forEach((code) => {
      if (found) return;
      const cleanedLng = this.formatLanguageCode(code);
      if (!this.options.supportedLngs || this.isSupportedCode(cleanedLng)) found = cleanedLng;
    });
    if (!found && this.options.supportedLngs) {
      codes.forEach((code) => {
        if (found) return;
        const lngScOnly = this.getScriptPartFromCode(code);
        if (this.isSupportedCode(lngScOnly)) return found = lngScOnly;
        const lngOnly = this.getLanguagePartFromCode(code);
        if (this.isSupportedCode(lngOnly)) return found = lngOnly;
        found = this.options.supportedLngs.find((supportedLng) => {
          if (supportedLng === lngOnly) return true;
          if (!supportedLng.includes("-") && !lngOnly.includes("-")) return false;
          if (supportedLng.includes("-") && !lngOnly.includes("-") && supportedLng.slice(0, supportedLng.indexOf("-")) === lngOnly) return true;
          if (supportedLng.startsWith(lngOnly) && lngOnly.length > 1) return true;
          return false;
        });
      });
    }
    if (!found) found = this.getFallbackCodes(this.options.fallbackLng)[0];
    return found;
  }
  getFallbackCodes(fallbacks, code) {
    if (!fallbacks) return [];
    if (typeof fallbacks === "function") fallbacks = fallbacks(code);
    if (isString(fallbacks)) fallbacks = [fallbacks];
    if (Array.isArray(fallbacks)) return fallbacks;
    if (!code) return fallbacks.default || [];
    let found = fallbacks[code];
    if (!found) found = fallbacks[this.getScriptPartFromCode(code)];
    if (!found) found = fallbacks[this.formatLanguageCode(code)];
    if (!found) found = fallbacks[this.getLanguagePartFromCode(code)];
    if (!found) found = fallbacks.default;
    return found || [];
  }
  toResolveHierarchy(code, fallbackCode) {
    const fallbackLng = this.options.fallbackLng;
    const fallbackLngKey = Array.isArray(fallbackLng) ? fallbackLng.join("|") : fallbackLng;
    if (fallbackLngKey !== this._cachedFallbackLng) {
      this.resolveHierarchyCache = {};
      this._cachedFallbackLng = fallbackLngKey;
    }
    const hasCacheableFallback = fallbackCode === void 0 || fallbackCode === false || isString(fallbackCode);
    const usesUncacheableOptionsFallback = fallbackCode === void 0 && typeof this.options.fallbackLng === "function";
    const cacheable = isString(code) && hasCacheableFallback && !usesUncacheableOptionsFallback;
    let cacheKey = null;
    if (cacheable) {
      let fallbackCacheKey;
      if (fallbackCode === void 0) fallbackCacheKey = "undefined";
      else if (fallbackCode === false) fallbackCacheKey = "boolean:false";
      else fallbackCacheKey = `string:${fallbackCode}`;
      cacheKey = `${code.length}:${code}|${fallbackCacheKey}`;
    }
    if (cacheKey !== null) {
      const cached = this.resolveHierarchyCache[cacheKey];
      if (cached !== void 0) return cached.slice();
    }
    const fallbackCodes = this.getFallbackCodes((fallbackCode === false ? [] : fallbackCode) || this.options.fallbackLng || [], code);
    const codes = [];
    const addCode = (c) => {
      if (!c) return;
      if (this.isSupportedCode(c)) {
        codes.push(c);
      } else {
        this.logger.warn(`rejecting language code not found in supportedLngs: ${c}`);
      }
    };
    if (isString(code) && (code.includes("-") || code.includes("_"))) {
      if (this.options.load !== "languageOnly") addCode(this.formatLanguageCode(code));
      if (this.options.load !== "languageOnly" && this.options.load !== "currentOnly") addCode(this.getScriptPartFromCode(code));
      if (this.options.load !== "currentOnly") addCode(this.getLanguagePartFromCode(code));
    } else if (isString(code)) {
      addCode(this.formatLanguageCode(code));
    }
    fallbackCodes.forEach((fc) => {
      if (!codes.includes(fc)) addCode(this.formatLanguageCode(fc));
    });
    if (cacheKey !== null) {
      this.resolveHierarchyCache[cacheKey] = codes;
      return codes.slice();
    }
    return codes;
  }
};
var suffixesOrder = {
  zero: 0,
  one: 1,
  two: 2,
  few: 3,
  many: 4,
  other: 5
};
var dummyRule = {
  select: (count) => count === 1 ? "one" : "other",
  resolvedOptions: () => ({
    pluralCategories: ["one", "other"]
  })
};
var PluralResolver = class {
  constructor(languageUtils, options = {}) {
    this.languageUtils = languageUtils;
    this.options = options;
    this.logger = baseLogger.create("pluralResolver");
    this.pluralRulesCache = {};
  }
  clearCache() {
    this.pluralRulesCache = {};
  }
  getRule(code, options = {}) {
    const cleanedCode = getCleanedCode(code === "dev" ? "en" : code);
    const type = options.ordinal ? "ordinal" : "cardinal";
    const cacheKey = JSON.stringify({
      cleanedCode,
      type
    });
    if (cacheKey in this.pluralRulesCache) {
      return this.pluralRulesCache[cacheKey];
    }
    let rule;
    try {
      rule = new Intl.PluralRules(cleanedCode, {
        type
      });
    } catch (err) {
      if (typeof Intl === "undefined") {
        this.logger.error("No Intl support, please use an Intl polyfill!");
        return dummyRule;
      }
      if (!code.match(/-|_/)) return dummyRule;
      const lngPart = this.languageUtils.getLanguagePartFromCode(code);
      rule = this.getRule(lngPart, options);
    }
    this.pluralRulesCache[cacheKey] = rule;
    return rule;
  }
  needsPlural(code, options = {}) {
    let rule = this.getRule(code, options);
    if (!rule) rule = this.getRule("dev", options);
    return rule?.resolvedOptions().pluralCategories.length > 1;
  }
  getPluralFormsOfKey(code, key, options = {}) {
    return this.getSuffixes(code, options).map((suffix) => `${key}${suffix}`);
  }
  getSuffixes(code, options = {}) {
    let rule = this.getRule(code, options);
    if (!rule) rule = this.getRule("dev", options);
    if (!rule) return [];
    return rule.resolvedOptions().pluralCategories.sort((pluralCategory1, pluralCategory2) => suffixesOrder[pluralCategory1] - suffixesOrder[pluralCategory2]).map((pluralCategory) => `${this.options.prepend}${options.ordinal ? `ordinal${this.options.prepend}` : ""}${pluralCategory}`);
  }
  getSuffix(code, count, options = {}) {
    const rule = this.getRule(code, options);
    if (rule) {
      return `${this.options.prepend}${options.ordinal ? `ordinal${this.options.prepend}` : ""}${rule.select(count)}`;
    }
    this.logger.warn(`no plural rule found for: ${code}`);
    return this.getSuffix("dev", count, options);
  }
};
var deepFindWithDefaults = (data, defaultData, key, keySeparator = ".", ignoreJSONStructure = true) => {
  let path2 = getPathWithDefaults(data, defaultData, key);
  if (!path2 && ignoreJSONStructure && isString(key)) {
    path2 = deepFind(data, key, keySeparator);
    if (path2 === void 0) path2 = deepFind(defaultData, key, keySeparator);
  }
  return path2;
};
var regexSafe = (val) => val.replace(/\$/g, "$$$$");
var Interpolator = class {
  constructor(options = {}) {
    this.logger = baseLogger.create("interpolator");
    this.options = options;
    this.format = options?.interpolation?.format || ((value) => value);
    this.init(options);
  }
  init(options = {}) {
    if (!options.interpolation) options.interpolation = {
      escapeValue: true
    };
    const {
      escape: escape$1,
      escapeValue,
      useRawValueToEscape,
      prefix,
      prefixEscaped,
      suffix,
      suffixEscaped,
      formatSeparator,
      unescapeSuffix,
      unescapePrefix,
      nestingPrefix,
      nestingPrefixEscaped,
      nestingSuffix,
      nestingSuffixEscaped,
      nestingOptionsSeparator,
      maxReplaces,
      alwaysFormat
    } = options.interpolation;
    this.escape = escape$1 !== void 0 ? escape$1 : escape;
    this.escapeValue = escapeValue !== void 0 ? escapeValue : true;
    this.useRawValueToEscape = useRawValueToEscape !== void 0 ? useRawValueToEscape : false;
    this.prefix = prefix ? regexEscape(prefix) : prefixEscaped || "{{";
    this.suffix = suffix ? regexEscape(suffix) : suffixEscaped || "}}";
    this.formatSeparator = formatSeparator || ",";
    this.unescapePrefix = unescapeSuffix ? "" : unescapePrefix ? regexEscape(unescapePrefix) : "-";
    this.unescapeSuffix = this.unescapePrefix ? "" : unescapeSuffix ? regexEscape(unescapeSuffix) : "";
    this.nestingPrefix = nestingPrefix ? regexEscape(nestingPrefix) : nestingPrefixEscaped || regexEscape("$t(");
    this.nestingSuffix = nestingSuffix ? regexEscape(nestingSuffix) : nestingSuffixEscaped || regexEscape(")");
    this.nestingOptionsSeparator = nestingOptionsSeparator || ",";
    this.maxReplaces = maxReplaces || 1e3;
    this.alwaysFormat = alwaysFormat !== void 0 ? alwaysFormat : false;
    this.resetRegExp();
  }
  reset() {
    if (this.options) this.init(this.options);
  }
  resetRegExp() {
    const getOrResetRegExp = (existingRegExp, pattern) => {
      if (existingRegExp?.source === pattern) {
        existingRegExp.lastIndex = 0;
        return existingRegExp;
      }
      return new RegExp(pattern, "g");
    };
    this.regexp = getOrResetRegExp(this.regexp, `${this.prefix}(.+?)${this.suffix}`);
    this.regexpUnescape = getOrResetRegExp(this.regexpUnescape, `${this.prefix}${this.unescapePrefix}(.+?)${this.unescapeSuffix}${this.suffix}`);
    this.nestingRegexp = getOrResetRegExp(this.nestingRegexp, `${this.nestingPrefix}((?:[^()"']+|"[^"]*"|'[^']*'|\\((?:[^()]|"[^"]*"|'[^']*')*\\))*?)${this.nestingSuffix}`);
  }
  interpolate(str, data, lng, options) {
    let match;
    let value;
    let replaces;
    const defaultData = this.options && this.options.interpolation && this.options.interpolation.defaultVariables || {};
    const handleFormat = (key) => {
      if (!key.includes(this.formatSeparator)) {
        const path2 = deepFindWithDefaults(data, defaultData, key, this.options.keySeparator, this.options.ignoreJSONStructure);
        return this.alwaysFormat ? this.format(path2, void 0, lng, {
          ...options,
          ...data,
          interpolationkey: key
        }) : path2;
      }
      const p = key.split(this.formatSeparator);
      const k = p.shift().trim();
      const f = p.join(this.formatSeparator).trim();
      return this.format(deepFindWithDefaults(data, defaultData, k, this.options.keySeparator, this.options.ignoreJSONStructure), f, lng, {
        ...options,
        ...data,
        interpolationkey: k
      });
    };
    this.resetRegExp();
    if (!this.escapeValue && typeof str === "string" && /\$t\([^)]*\{[^}]*\{\{/.test(str)) {
      this.logger.warn("nesting options string contains interpolated variables with escapeValue: false \u2014 if any of those values are attacker-controlled they can inject additional nesting options (e.g. redirect lng/ns). Sanitise untrusted input before passing it to t(), or keep escapeValue: true.");
    }
    const missingInterpolationHandler = options?.missingInterpolationHandler || this.options.missingInterpolationHandler;
    const skipOnVariables = options?.interpolation?.skipOnVariables !== void 0 ? options.interpolation.skipOnVariables : this.options.interpolation.skipOnVariables;
    const todos = [{
      regex: this.regexpUnescape,
      safeValue: (val) => val
    }, {
      regex: this.regexp,
      safeValue: (val) => this.escapeValue ? this.escape(val) : val
    }];
    todos.forEach((todo) => {
      replaces = 0;
      while (match = todo.regex.exec(str)) {
        const matchedVar = match[1].trim();
        value = handleFormat(matchedVar);
        if (value === void 0) {
          if (typeof missingInterpolationHandler === "function") {
            const temp = missingInterpolationHandler(str, match, options);
            value = isString(temp) ? temp : "";
          } else if (options && Object.prototype.hasOwnProperty.call(options, matchedVar)) {
            value = "";
          } else if (skipOnVariables) {
            value = match[0];
            continue;
          } else {
            this.logger.warn(`missed to pass in variable ${matchedVar} for interpolating ${str}`);
            value = "";
          }
        } else if (!isString(value) && !this.useRawValueToEscape) {
          value = makeString(value);
        }
        const safeValue = todo.safeValue(value);
        str = str.replace(match[0], regexSafe(safeValue));
        if (skipOnVariables) {
          todo.regex.lastIndex += safeValue.length;
          todo.regex.lastIndex -= match[0].length;
        } else {
          todo.regex.lastIndex = 0;
        }
        replaces++;
        if (replaces >= this.maxReplaces) {
          break;
        }
      }
    });
    return str;
  }
  nest(str, fc, options = {}) {
    let match;
    let value;
    let clonedOptions;
    const handleHasOptions = (key, inheritedOptions) => {
      const sep = this.nestingOptionsSeparator;
      if (!key.includes(sep)) return key;
      const c = key.split(new RegExp(`${regexEscape(sep)}[ ]*{`));
      let optionsString = `{${c[1]}`;
      key = c[0];
      optionsString = this.interpolate(optionsString, clonedOptions);
      const matchedSingleQuotes = optionsString.match(/'/g);
      const matchedDoubleQuotes = optionsString.match(/"/g);
      if ((matchedSingleQuotes?.length ?? 0) % 2 === 0 && !matchedDoubleQuotes || (matchedDoubleQuotes?.length ?? 0) % 2 !== 0) {
        optionsString = optionsString.replace(/'/g, '"');
      }
      try {
        clonedOptions = JSON.parse(optionsString);
        if (inheritedOptions) clonedOptions = {
          ...inheritedOptions,
          ...clonedOptions
        };
      } catch (e) {
        this.logger.warn(`failed parsing options string in nesting for key ${key}`, e);
        return `${key}${sep}${optionsString}`;
      }
      if (clonedOptions.defaultValue && clonedOptions.defaultValue.includes(this.prefix)) delete clonedOptions.defaultValue;
      return key;
    };
    while (match = this.nestingRegexp.exec(str)) {
      let formatters = [];
      clonedOptions = {
        ...options
      };
      clonedOptions = clonedOptions.replace && !isString(clonedOptions.replace) ? clonedOptions.replace : clonedOptions;
      clonedOptions.applyPostProcessor = false;
      delete clonedOptions.defaultValue;
      const keyEndIndex = /{.*}/s.test(match[1]) ? match[1].lastIndexOf("}") + 1 : match[1].indexOf(this.formatSeparator);
      if (keyEndIndex !== -1) {
        formatters = match[1].slice(keyEndIndex).split(this.formatSeparator).map((elem) => elem.trim()).filter(Boolean);
        match[1] = match[1].slice(0, keyEndIndex);
      }
      value = fc(handleHasOptions.call(this, match[1].trim(), clonedOptions), clonedOptions);
      if (value && match[0] === str && !isString(value)) return value;
      if (!isString(value)) value = makeString(value);
      if (!value) {
        this.logger.warn(`missed to resolve ${match[1]} for nesting ${str}`);
        value = "";
      }
      if (formatters.length) {
        value = formatters.reduce((v, f) => this.format(v, f, options.lng, {
          ...options,
          interpolationkey: match[1].trim()
        }), value.trim());
      }
      str = str.replace(match[0], value);
      this.regexp.lastIndex = 0;
    }
    return str;
  }
};
var parseFormatStr = (formatStr) => {
  let formatName = formatStr.toLowerCase().trim();
  const formatOptions = {};
  if (formatStr.includes("(")) {
    const p = formatStr.split("(");
    formatName = p[0].toLowerCase().trim();
    const optStr = p[1].slice(0, -1);
    if (formatName === "currency" && !optStr.includes(":")) {
      if (!formatOptions.currency) formatOptions.currency = optStr.trim();
    } else if (formatName === "relativetime" && !optStr.includes(":")) {
      if (!formatOptions.range) formatOptions.range = optStr.trim();
    } else {
      const opts = optStr.split(";");
      opts.forEach((opt) => {
        if (opt) {
          const [key, ...rest] = opt.split(":");
          const val = rest.join(":").trim().replace(/^'+|'+$/g, "");
          const trimmedKey = key.trim();
          if (!formatOptions[trimmedKey]) formatOptions[trimmedKey] = val;
          if (val === "false") formatOptions[trimmedKey] = false;
          if (val === "true") formatOptions[trimmedKey] = true;
          if (!isNaN(val)) formatOptions[trimmedKey] = parseInt(val, 10);
        }
      });
    }
  }
  return {
    formatName,
    formatOptions
  };
};
var createCachedFormatter = (fn) => {
  const cache = {};
  return (v, l, o) => {
    let optForCache = o;
    if (o && o.interpolationkey && o.formatParams && o.formatParams[o.interpolationkey] && o[o.interpolationkey]) {
      optForCache = {
        ...optForCache,
        [o.interpolationkey]: void 0
      };
    }
    const key = l + JSON.stringify(optForCache);
    let frm = cache[key];
    if (!frm) {
      frm = fn(getCleanedCode(l), o);
      cache[key] = frm;
    }
    return frm(v);
  };
};
var createNonCachedFormatter = (fn) => (v, l, o) => fn(getCleanedCode(l), o)(v);
var Formatter = class {
  constructor(options = {}) {
    this.logger = baseLogger.create("formatter");
    this.options = options;
    this.init(options);
  }
  init(services, options = {
    interpolation: {}
  }) {
    this.formatSeparator = options.interpolation.formatSeparator || ",";
    const cf = options.cacheInBuiltFormats ? createCachedFormatter : createNonCachedFormatter;
    this.formats = {
      number: cf((lng, opt) => {
        const formatter = new Intl.NumberFormat(lng, {
          ...opt
        });
        return (val) => formatter.format(val);
      }),
      currency: cf((lng, opt) => {
        const formatter = new Intl.NumberFormat(lng, {
          ...opt,
          style: "currency"
        });
        return (val) => formatter.format(val);
      }),
      datetime: cf((lng, opt) => {
        const formatter = new Intl.DateTimeFormat(lng, {
          ...opt
        });
        return (val) => formatter.format(val);
      }),
      relativetime: cf((lng, opt) => {
        const formatter = new Intl.RelativeTimeFormat(lng, {
          ...opt
        });
        return (val) => formatter.format(val, opt.range || "day");
      }),
      list: cf((lng, opt) => {
        const formatter = new Intl.ListFormat(lng, {
          ...opt
        });
        return (val) => formatter.format(val);
      })
    };
  }
  add(name, fc) {
    this.formats[name.toLowerCase().trim()] = fc;
  }
  addCached(name, fc) {
    this.formats[name.toLowerCase().trim()] = createCachedFormatter(fc);
  }
  format(value, format, lng, options = {}) {
    if (!format) return value;
    if (value == null) return value;
    const rawFormats = format.split(this.formatSeparator);
    const formats = [];
    for (let i = 0; i < rawFormats.length; i++) {
      let f = rawFormats[i];
      while (f.indexOf("(") > -1 && !f.includes(")") && i + 1 < rawFormats.length) {
        f = `${f}${this.formatSeparator}${rawFormats[++i]}`;
      }
      formats.push(f);
    }
    const result = formats.reduce((mem, f) => {
      const {
        formatName,
        formatOptions
      } = parseFormatStr(f);
      if (this.formats[formatName]) {
        let formatted = mem;
        try {
          const valOptions = options?.formatParams?.[options.interpolationkey] || {};
          const l = valOptions.locale || valOptions.lng || options.locale || options.lng || lng;
          formatted = this.formats[formatName](mem, l, {
            ...formatOptions,
            ...options,
            ...valOptions
          });
        } catch (error) {
          this.logger.warn(error);
        }
        return formatted;
      } else {
        this.logger.warn(`there was no format function for ${formatName}`);
      }
      return mem;
    }, value);
    return result;
  }
};
var removePending = (q, name) => {
  if (q.pending[name] !== void 0) {
    delete q.pending[name];
    q.pendingCount--;
  }
};
var Connector = class extends EventEmitter {
  constructor(backend, store, services, options = {}) {
    super();
    this.backend = backend;
    this.store = store;
    this.services = services;
    this.languageUtils = services.languageUtils;
    this.options = options;
    this.logger = baseLogger.create("backendConnector");
    this.waitingReads = [];
    this.maxParallelReads = options.maxParallelReads || 10;
    this.readingCalls = 0;
    this.maxRetries = options.maxRetries >= 0 ? options.maxRetries : 5;
    this.retryTimeout = options.retryTimeout >= 1 ? options.retryTimeout : 350;
    this.state = {};
    this.queue = [];
    this.backend?.init?.(services, options.backend, options);
  }
  queueLoad(languages, namespaces, options, callback) {
    const toLoad = {};
    const pending = {};
    const toLoadLanguages = {};
    const toLoadNamespaces = {};
    languages.forEach((lng) => {
      let hasAllNamespaces = true;
      namespaces.forEach((ns) => {
        const name = `${lng}|${ns}`;
        if (!options.reload && this.store.hasResourceBundle(lng, ns)) {
          this.state[name] = 2;
        } else if (this.state[name] < 0) ;
        else if (this.state[name] === 1) {
          if (pending[name] === void 0) pending[name] = true;
        } else {
          this.state[name] = 1;
          hasAllNamespaces = false;
          if (pending[name] === void 0) pending[name] = true;
          if (toLoad[name] === void 0) toLoad[name] = true;
          if (toLoadNamespaces[ns] === void 0) toLoadNamespaces[ns] = true;
        }
      });
      if (!hasAllNamespaces) toLoadLanguages[lng] = true;
    });
    if (Object.keys(toLoad).length || Object.keys(pending).length) {
      this.queue.push({
        pending,
        pendingCount: Object.keys(pending).length,
        loaded: {},
        errors: [],
        callback
      });
    }
    return {
      toLoad: Object.keys(toLoad),
      pending: Object.keys(pending),
      toLoadLanguages: Object.keys(toLoadLanguages),
      toLoadNamespaces: Object.keys(toLoadNamespaces)
    };
  }
  loaded(name, err, data) {
    const s = name.split("|");
    const lng = s[0];
    const ns = s[1];
    if (err) this.emit("failedLoading", lng, ns, err);
    if (!err && data) {
      this.store.addResourceBundle(lng, ns, data, void 0, void 0, {
        skipCopy: true
      });
    }
    this.state[name] = err ? -1 : 2;
    if (err && data) this.state[name] = 0;
    const loaded = {};
    this.queue.forEach((q) => {
      pushPath(q.loaded, [lng], ns);
      removePending(q, name);
      if (err) q.errors.push(err);
      if (q.pendingCount === 0 && !q.done) {
        Object.keys(q.loaded).forEach((l) => {
          if (!loaded[l]) loaded[l] = {};
          const loadedKeys = q.loaded[l];
          if (loadedKeys.length) {
            loadedKeys.forEach((n) => {
              if (loaded[l][n] === void 0) loaded[l][n] = true;
            });
          }
        });
        q.done = true;
        if (q.errors.length) {
          q.callback(q.errors);
        } else {
          q.callback();
        }
      }
    });
    this.emit("loaded", loaded);
    this.queue = this.queue.filter((q) => !q.done);
  }
  read(lng, ns, fcName, tried = 0, wait = this.retryTimeout, callback) {
    if (!lng.length) return callback(null, {});
    if (this.readingCalls >= this.maxParallelReads) {
      this.waitingReads.push({
        lng,
        ns,
        fcName,
        tried,
        wait,
        callback
      });
      return;
    }
    this.readingCalls++;
    const resolver = (err, data) => {
      this.readingCalls--;
      if (this.waitingReads.length > 0) {
        const next = this.waitingReads.shift();
        this.read(next.lng, next.ns, next.fcName, next.tried, next.wait, next.callback);
      }
      if (err && data && tried < this.maxRetries) {
        setTimeout(() => {
          this.read(lng, ns, fcName, tried + 1, wait * 2, callback);
        }, wait);
        return;
      }
      callback(err, data);
    };
    const fc = this.backend[fcName].bind(this.backend);
    if (fc.length === 2) {
      try {
        const r = fc(lng, ns);
        if (r && typeof r.then === "function") {
          r.then((data) => resolver(null, data)).catch(resolver);
        } else {
          resolver(null, r);
        }
      } catch (err) {
        resolver(err);
      }
      return;
    }
    return fc(lng, ns, resolver);
  }
  prepareLoading(languages, namespaces, options = {}, callback) {
    if (!this.backend) {
      this.logger.warn("No backend was added via i18next.use. Will not load resources.");
      return callback && callback();
    }
    if (isString(languages)) languages = this.languageUtils.toResolveHierarchy(languages);
    if (isString(namespaces)) namespaces = [namespaces];
    const toLoad = this.queueLoad(languages, namespaces, options, callback);
    if (!toLoad.toLoad.length) {
      if (!toLoad.pending.length) callback();
      return null;
    }
    toLoad.toLoad.forEach((name) => {
      this.loadOne(name);
    });
  }
  load(languages, namespaces, callback) {
    this.prepareLoading(languages, namespaces, {}, callback);
  }
  reload(languages, namespaces, callback) {
    this.prepareLoading(languages, namespaces, {
      reload: true
    }, callback);
  }
  loadOne(name, prefix = "") {
    const s = name.split("|");
    const lng = s[0];
    const ns = s[1];
    this.read(lng, ns, "read", void 0, void 0, (err, data) => {
      if (err) this.logger.warn(`${prefix}loading namespace ${ns} for language ${lng} failed`, err);
      if (!err && data) this.logger.log(`${prefix}loaded namespace ${ns} for language ${lng}`, data);
      this.loaded(name, err, data);
    });
  }
  saveMissing(languages, namespace, key, fallbackValue, isUpdate, options = {}, clb = () => {
  }) {
    if (this.services?.utils?.hasLoadedNamespace && !this.services?.utils?.hasLoadedNamespace(namespace)) {
      this.logger.warn(`did not save key "${key}" as the namespace "${namespace}" was not yet loaded`, "This means something IS WRONG in your setup. You access the t function before i18next.init / i18next.loadNamespace / i18next.changeLanguage was done. Wait for the callback or Promise to resolve before accessing it!!!");
      return;
    }
    if (key === void 0 || key === null || key === "") return;
    if (this.backend?.create) {
      const opts = {
        ...options,
        isUpdate
      };
      const fc = this.backend.create.bind(this.backend);
      if (fc.length < 6) {
        try {
          let r;
          if (fc.length === 5) {
            r = fc(languages, namespace, key, fallbackValue, opts);
          } else {
            r = fc(languages, namespace, key, fallbackValue);
          }
          if (r && typeof r.then === "function") {
            r.then((data) => clb(null, data)).catch(clb);
          } else {
            clb(null, r);
          }
        } catch (err) {
          clb(err);
        }
      } else {
        fc(languages, namespace, key, fallbackValue, clb, opts);
      }
    }
    if (!languages || !languages[0]) return;
    this.store.addResource(languages[0], namespace, key, fallbackValue);
  }
};
var get = () => ({
  debug: false,
  initAsync: true,
  ns: ["translation"],
  defaultNS: ["translation"],
  fallbackLng: ["dev"],
  fallbackNS: false,
  supportedLngs: false,
  nonExplicitSupportedLngs: false,
  load: "all",
  preload: false,
  keySeparator: ".",
  nsSeparator: ":",
  pluralSeparator: "_",
  contextSeparator: "_",
  enableSelector: false,
  partialBundledLanguages: false,
  saveMissing: false,
  updateMissing: false,
  saveMissingTo: "fallback",
  saveMissingPlurals: true,
  missingKeyHandler: false,
  missingInterpolationHandler: false,
  postProcess: false,
  postProcessPassResolved: false,
  returnNull: false,
  returnEmptyString: true,
  returnObjects: false,
  joinArrays: false,
  returnedObjectHandler: false,
  parseMissingKeyHandler: false,
  appendNamespaceToMissingKey: false,
  appendNamespaceToCIMode: false,
  overloadTranslationOptionHandler: (args) => {
    let ret = {};
    if (typeof args[1] === "object") ret = args[1];
    if (isString(args[1])) ret.defaultValue = args[1];
    if (isString(args[2])) ret.tDescription = args[2];
    if (typeof args[2] === "object" || typeof args[3] === "object") {
      const options = args[3] || args[2];
      Object.keys(options).forEach((key) => {
        ret[key] = options[key];
      });
    }
    return ret;
  },
  interpolation: {
    escapeValue: true,
    prefix: "{{",
    suffix: "}}",
    formatSeparator: ",",
    unescapePrefix: "-",
    nestingPrefix: "$t(",
    nestingSuffix: ")",
    nestingOptionsSeparator: ",",
    maxReplaces: 1e3,
    skipOnVariables: true
  },
  cacheInBuiltFormats: true
});
var transformOptions = (options) => {
  if (isString(options.ns)) options.ns = [options.ns];
  if (isString(options.fallbackLng)) options.fallbackLng = [options.fallbackLng];
  if (isString(options.fallbackNS)) options.fallbackNS = [options.fallbackNS];
  if (options.supportedLngs && !options.supportedLngs.includes("cimode")) {
    options.supportedLngs = options.supportedLngs.concat(["cimode"]);
  }
  return options;
};
var noop = () => {
};
var bindMemberFunctions = (inst) => {
  const mems = Object.getOwnPropertyNames(Object.getPrototypeOf(inst));
  mems.forEach((mem) => {
    if (typeof inst[mem] === "function") {
      inst[mem] = inst[mem].bind(inst);
    }
  });
};
var I18n = class _I18n extends EventEmitter {
  constructor(options = {}, callback) {
    super();
    this.options = transformOptions(options);
    this.services = {};
    this.logger = baseLogger;
    this.modules = {
      external: []
    };
    bindMemberFunctions(this);
    if (callback && !this.isInitialized && !options.isClone) {
      if (!this.options.initAsync) {
        this.init(options, callback);
        return this;
      }
      setTimeout(() => {
        this.init(options, callback);
      }, 0);
    }
  }
  init(options = {}, callback) {
    this.isInitializing = true;
    if (typeof options === "function") {
      callback = options;
      options = {};
    }
    if (options.defaultNS == null && options.ns) {
      if (isString(options.ns)) {
        options.defaultNS = options.ns;
      } else if (!options.ns.includes("translation")) {
        options.defaultNS = options.ns[0];
      }
    }
    const defOpts = get();
    this.options = {
      ...defOpts,
      ...this.options,
      ...transformOptions(options)
    };
    this.options.interpolation = {
      ...defOpts.interpolation,
      ...this.options.interpolation
    };
    if (options.keySeparator !== void 0) {
      this.options.userDefinedKeySeparator = options.keySeparator;
    }
    if (options.nsSeparator !== void 0) {
      this.options.userDefinedNsSeparator = options.nsSeparator;
    }
    if (typeof this.options.overloadTranslationOptionHandler !== "function") {
      this.options.overloadTranslationOptionHandler = defOpts.overloadTranslationOptionHandler;
    }
    const createClassOnDemand = (ClassOrObject) => {
      if (!ClassOrObject) return null;
      if (typeof ClassOrObject === "function") return new ClassOrObject();
      return ClassOrObject;
    };
    if (!this.options.isClone) {
      if (this.modules.logger) {
        baseLogger.init(createClassOnDemand(this.modules.logger), this.options);
      } else {
        baseLogger.init(null, this.options);
      }
      let formatter;
      if (this.modules.formatter) {
        formatter = this.modules.formatter;
      } else {
        formatter = Formatter;
      }
      const lu = new LanguageUtil(this.options);
      this.store = new ResourceStore(this.options.resources, this.options);
      const s = this.services;
      s.logger = baseLogger;
      s.resourceStore = this.store;
      s.languageUtils = lu;
      s.pluralResolver = new PluralResolver(lu, {
        prepend: this.options.pluralSeparator
      });
      if (formatter) {
        s.formatter = createClassOnDemand(formatter);
        if (s.formatter.init) s.formatter.init(s, this.options);
        this.options.interpolation.format = s.formatter.format.bind(s.formatter);
      }
      s.interpolator = new Interpolator(this.options);
      s.utils = {
        hasLoadedNamespace: this.hasLoadedNamespace.bind(this)
      };
      s.backendConnector = new Connector(createClassOnDemand(this.modules.backend), s.resourceStore, s, this.options);
      s.backendConnector.on("*", (event, ...args) => {
        this.emit(event, ...args);
      });
      if (this.modules.languageDetector) {
        s.languageDetector = createClassOnDemand(this.modules.languageDetector);
        if (s.languageDetector.init) s.languageDetector.init(s, this.options.detection, this.options);
      }
      if (this.modules.i18nFormat) {
        s.i18nFormat = createClassOnDemand(this.modules.i18nFormat);
        if (s.i18nFormat.init) s.i18nFormat.init(this);
      }
      this.translator = new Translator(this.services, this.options);
      this.translator.on("*", (event, ...args) => {
        this.emit(event, ...args);
      });
      this.modules.external.forEach((m) => {
        if (m.init) m.init(this);
      });
    }
    this.format = this.options.interpolation.format;
    if (!callback) callback = noop;
    if (this.options.fallbackLng && !this.services.languageDetector && !this.options.lng) {
      const codes = this.services.languageUtils.getFallbackCodes(this.options.fallbackLng);
      if (codes.length > 0 && codes[0] !== "dev") this.options.lng = codes[0];
    }
    if (!this.services.languageDetector && !this.options.lng) {
      this.logger.warn("init: no languageDetector is used and no lng is defined");
    }
    const storeApi = ["getResource", "hasResourceBundle", "getResourceBundle", "getDataByLanguage"];
    storeApi.forEach((fcName) => {
      this[fcName] = (...args) => this.store[fcName](...args);
    });
    const storeApiChained = ["addResource", "addResources", "addResourceBundle", "removeResourceBundle"];
    storeApiChained.forEach((fcName) => {
      this[fcName] = (...args) => {
        this.store[fcName](...args);
        return this;
      };
    });
    const deferred = defer();
    const load = () => {
      const finish = (err, t2) => {
        this.isInitializing = false;
        if (this.isInitialized && !this.initializedStoreOnce) this.logger.warn("init: i18next is already initialized. You should call init just once!");
        this.isInitialized = true;
        if (!this.options.isClone) this.logger.log("initialized", this.options);
        this.emit("initialized", this.options);
        deferred.resolve(t2);
        callback(err, t2);
      };
      if ((this.languages || this.isLanguageChangingTo) && !this.isInitialized) return finish(null, this.t.bind(this));
      this.changeLanguage(this.options.lng, finish);
    };
    if (this.options.resources || !this.options.initAsync) {
      load();
    } else {
      setTimeout(load, 0);
    }
    return deferred;
  }
  loadResources(language, callback = noop) {
    let usedCallback = callback;
    const usedLng = isString(language) ? language : this.language;
    if (typeof language === "function") usedCallback = language;
    if (!this.options.resources || this.options.partialBundledLanguages) {
      if (usedLng?.toLowerCase() === "cimode" && (!this.options.preload || this.options.preload.length === 0)) return usedCallback();
      const toLoad = [];
      const append = (lng) => {
        if (!lng) return;
        if (lng === "cimode") return;
        const lngs = this.services.languageUtils.toResolveHierarchy(lng);
        lngs.forEach((l) => {
          if (l === "cimode") return;
          if (!toLoad.includes(l)) toLoad.push(l);
        });
      };
      if (!usedLng) {
        const fallbacks = this.services.languageUtils.getFallbackCodes(this.options.fallbackLng);
        fallbacks.forEach((l) => append(l));
      } else {
        append(usedLng);
      }
      this.options.preload?.forEach?.((l) => append(l));
      this.services.backendConnector.load(toLoad, this.options.ns, (e) => {
        if (!e && !this.resolvedLanguage && this.language) this.setResolvedLanguage(this.language);
        usedCallback(e);
      });
    } else {
      usedCallback(null);
    }
  }
  reloadResources(lngs, ns, callback) {
    const deferred = defer();
    if (typeof lngs === "function") {
      callback = lngs;
      lngs = void 0;
    }
    if (typeof ns === "function") {
      callback = ns;
      ns = void 0;
    }
    if (!lngs) lngs = this.languages;
    if (!ns) ns = this.options.ns;
    if (!callback) callback = noop;
    this.services.backendConnector.reload(lngs, ns, (err) => {
      deferred.resolve();
      callback(err);
    });
    return deferred;
  }
  use(module) {
    if (!module) throw new Error("You are passing an undefined module! Please check the object you are passing to i18next.use()");
    if (!module.type) throw new Error("You are passing a wrong module! Please check the object you are passing to i18next.use()");
    if (module.type === "backend") {
      this.modules.backend = module;
    }
    if (module.type === "logger" || module.log && module.warn && module.error) {
      this.modules.logger = module;
    }
    if (module.type === "languageDetector") {
      this.modules.languageDetector = module;
    }
    if (module.type === "i18nFormat") {
      this.modules.i18nFormat = module;
    }
    if (module.type === "postProcessor") {
      postProcessor.addPostProcessor(module);
    }
    if (module.type === "formatter") {
      this.modules.formatter = module;
    }
    if (module.type === "3rdParty") {
      this.modules.external.push(module);
    }
    return this;
  }
  setResolvedLanguage(l) {
    if (!l || !this.languages) return;
    if (["cimode", "dev"].includes(l)) return;
    for (let li = 0; li < this.languages.length; li++) {
      const lngInLngs = this.languages[li];
      if (["cimode", "dev"].includes(lngInLngs)) continue;
      if (this.store.hasLanguageSomeTranslations(lngInLngs)) {
        this.resolvedLanguage = lngInLngs;
        break;
      }
    }
    if (!this.resolvedLanguage && !this.languages.includes(l) && this.store.hasLanguageSomeTranslations(l)) {
      this.resolvedLanguage = l;
      this.languages.unshift(l);
    }
  }
  changeLanguage(lng, callback) {
    this.isLanguageChangingTo = lng;
    const deferred = defer();
    this.emit("languageChanging", lng);
    const setLngProps = (l) => {
      this.language = l;
      this.languages = this.services.languageUtils.toResolveHierarchy(l);
      this.resolvedLanguage = void 0;
      this.setResolvedLanguage(l);
    };
    const done = (err, l) => {
      if (l) {
        if (this.isLanguageChangingTo === lng) {
          setLngProps(l);
          this.translator.changeLanguage(l);
          this.isLanguageChangingTo = void 0;
          this.emit("languageChanged", l);
          this.logger.log("languageChanged", l);
        }
      } else {
        this.isLanguageChangingTo = void 0;
      }
      deferred.resolve((...args) => this.t(...args));
      if (callback) callback(err, (...args) => this.t(...args));
    };
    const setLng = (lngs) => {
      if (!lng && !lngs && this.services.languageDetector) lngs = [];
      const fl = isString(lngs) ? lngs : lngs && lngs[0];
      const l = this.store.hasLanguageSomeTranslations(fl) ? fl : this.services.languageUtils.getBestMatchFromCodes(isString(lngs) ? [lngs] : lngs);
      if (l) {
        if (!this.language) {
          setLngProps(l);
        }
        if (!this.translator.language) this.translator.changeLanguage(l);
        this.services.languageDetector?.cacheUserLanguage?.(l);
      }
      this.loadResources(l, (err) => {
        done(err, l);
      });
    };
    if (!lng && this.services.languageDetector && !this.services.languageDetector.async) {
      setLng(this.services.languageDetector.detect());
    } else if (!lng && this.services.languageDetector && this.services.languageDetector.async) {
      if (this.services.languageDetector.detect.length === 0) {
        this.services.languageDetector.detect().then(setLng);
      } else {
        this.services.languageDetector.detect(setLng);
      }
    } else {
      setLng(lng);
    }
    return deferred;
  }
  getFixedT(lng, ns, keyPrefix, fixedOpts) {
    const scopeNs = fixedOpts?.scopeNs;
    const fixedT = (key, opts, ...rest) => {
      let o;
      if (typeof opts !== "object") {
        o = this.options.overloadTranslationOptionHandler([key, opts].concat(rest));
      } else {
        o = {
          ...opts
        };
      }
      o.lng = o.lng || fixedT.lng;
      o.lngs = o.lngs || fixedT.lngs;
      const explicitCallNs = o.ns !== void 0 && o.ns !== null;
      o.ns = o.ns || fixedT.ns;
      if (o.keyPrefix !== "") o.keyPrefix = o.keyPrefix || keyPrefix || fixedT.keyPrefix;
      const selectorOpts = {
        ...this.options,
        ...o
      };
      if (Array.isArray(scopeNs) && !explicitCallNs) selectorOpts.ns = scopeNs;
      if (typeof o.keyPrefix === "function") o.keyPrefix = keysFromSelector(o.keyPrefix, selectorOpts);
      const keySeparator = this.options.keySeparator || ".";
      let resultKey;
      if (o.keyPrefix && Array.isArray(key)) {
        resultKey = key.map((k) => {
          if (typeof k === "function") k = keysFromSelector(k, selectorOpts);
          return `${o.keyPrefix}${keySeparator}${k}`;
        });
      } else {
        if (typeof key === "function") key = keysFromSelector(key, selectorOpts);
        resultKey = o.keyPrefix ? `${o.keyPrefix}${keySeparator}${key}` : key;
      }
      return this.t(resultKey, o);
    };
    if (isString(lng)) {
      fixedT.lng = lng;
    } else {
      fixedT.lngs = lng;
    }
    fixedT.ns = ns;
    fixedT.keyPrefix = keyPrefix;
    return fixedT;
  }
  t(...args) {
    return this.translator?.translate(...args);
  }
  exists(...args) {
    return this.translator?.exists(...args);
  }
  setDefaultNamespace(ns) {
    this.options.defaultNS = ns;
  }
  hasLoadedNamespace(ns, options = {}) {
    if (!this.isInitialized) {
      this.logger.warn("hasLoadedNamespace: i18next was not initialized", this.languages);
      return false;
    }
    if (!this.languages || !this.languages.length) {
      this.logger.warn("hasLoadedNamespace: i18n.languages were undefined or empty", this.languages);
      return false;
    }
    const lng = options.lng || this.resolvedLanguage || this.languages[0];
    const fallbackLng = this.options ? this.options.fallbackLng : false;
    const lastLng = this.languages[this.languages.length - 1];
    if (lng.toLowerCase() === "cimode") return true;
    const loadNotPending = (l, n) => {
      const loadState = this.services.backendConnector.state[`${l}|${n}`];
      return loadState === -1 || loadState === 0 || loadState === 2;
    };
    if (options.precheck) {
      const preResult = options.precheck(this, loadNotPending);
      if (preResult !== void 0) return preResult;
    }
    if (this.hasResourceBundle(lng, ns)) return true;
    if (!this.services.backendConnector.backend || this.options.resources && !this.options.partialBundledLanguages) return true;
    if (loadNotPending(lng, ns) && (!fallbackLng || loadNotPending(lastLng, ns))) return true;
    return false;
  }
  loadNamespaces(ns, callback) {
    const deferred = defer();
    if (!this.options.ns) {
      if (callback) callback();
      return Promise.resolve();
    }
    if (isString(ns)) ns = [ns];
    ns.forEach((n) => {
      if (!this.options.ns.includes(n)) this.options.ns.push(n);
    });
    this.loadResources((err) => {
      deferred.resolve();
      if (callback) callback(err);
    });
    return deferred;
  }
  loadLanguages(lngs, callback) {
    const deferred = defer();
    if (isString(lngs)) lngs = [lngs];
    const preloaded = this.options.preload || [];
    const newLngs = lngs.filter((lng) => !preloaded.includes(lng) && this.services.languageUtils.isSupportedCode(lng));
    if (!newLngs.length) {
      if (callback) callback();
      return Promise.resolve();
    }
    this.options.preload = preloaded.concat(newLngs);
    this.loadResources((err) => {
      deferred.resolve();
      if (callback) callback(err);
    });
    return deferred;
  }
  dir(lng) {
    if (!lng) lng = this.resolvedLanguage || (this.languages?.length > 0 ? this.languages[0] : this.language);
    if (!lng) return "rtl";
    try {
      const l = new Intl.Locale(lng);
      if (l && l.getTextInfo) {
        const ti = l.getTextInfo();
        if (ti && ti.direction) return ti.direction;
      }
    } catch (e) {
    }
    const rtlLngs = ["ar", "shu", "sqr", "ssh", "xaa", "yhd", "yud", "aao", "abh", "abv", "acm", "acq", "acw", "acx", "acy", "adf", "ads", "aeb", "aec", "afb", "ajp", "apc", "apd", "arb", "arq", "ars", "ary", "arz", "auz", "avl", "ayh", "ayl", "ayn", "ayp", "bbz", "pga", "he", "iw", "ps", "pbt", "pbu", "pst", "prp", "prd", "ug", "ur", "ydd", "yds", "yih", "ji", "yi", "hbo", "men", "xmn", "fa", "jpr", "peo", "pes", "prs", "dv", "sam", "ckb"];
    const languageUtils = this.services?.languageUtils || new LanguageUtil(get());
    if (lng.toLowerCase().indexOf("-latn") > 1) return "ltr";
    return rtlLngs.includes(languageUtils.getLanguagePartFromCode(lng)) || lng.toLowerCase().indexOf("-arab") > 1 ? "rtl" : "ltr";
  }
  static createInstance(options = {}, callback) {
    const instance2 = new _I18n(options, callback);
    instance2.createInstance = _I18n.createInstance;
    return instance2;
  }
  cloneInstance(options = {}, callback = noop) {
    const forkResourceStore = options.forkResourceStore;
    if (forkResourceStore) delete options.forkResourceStore;
    const mergedOptions = {
      ...this.options,
      ...options,
      ...{
        isClone: true
      }
    };
    const clone = new _I18n(mergedOptions);
    if (options.debug !== void 0 || options.prefix !== void 0) {
      clone.logger = clone.logger.clone(options);
    }
    const membersToCopy = ["store", "services", "language"];
    membersToCopy.forEach((m) => {
      clone[m] = this[m];
    });
    clone.services = {
      ...this.services
    };
    clone.services.utils = {
      hasLoadedNamespace: clone.hasLoadedNamespace.bind(clone)
    };
    if (forkResourceStore) {
      const clonedData = Object.keys(this.store.data).reduce((prev, l) => {
        prev[l] = {
          ...this.store.data[l]
        };
        prev[l] = Object.keys(prev[l]).reduce((acc, n) => {
          acc[n] = {
            ...prev[l][n]
          };
          return acc;
        }, prev[l]);
        return prev;
      }, {});
      clone.store = new ResourceStore(clonedData, mergedOptions);
      clone.services.resourceStore = clone.store;
    }
    if (options.interpolation) {
      const defOpts = get();
      const mergedInterpolation = {
        ...defOpts.interpolation,
        ...this.options.interpolation,
        ...options.interpolation
      };
      const mergedForInterpolator = {
        ...mergedOptions,
        interpolation: mergedInterpolation
      };
      clone.services.interpolator = new Interpolator(mergedForInterpolator);
    }
    clone.translator = new Translator(clone.services, mergedOptions);
    clone.translator.on("*", (event, ...args) => {
      clone.emit(event, ...args);
    });
    clone.init(mergedOptions, callback);
    clone.translator.options = mergedOptions;
    clone.translator.backendConnector.services.utils = {
      hasLoadedNamespace: clone.hasLoadedNamespace.bind(clone)
    };
    return clone;
  }
  toJSON() {
    return {
      options: this.options,
      store: this.store,
      language: this.language,
      languages: this.languages,
      resolvedLanguage: this.resolvedLanguage
    };
  }
};
var instance = I18n.createInstance();
var createInstance = instance.createInstance;
var dir = instance.dir;
var init = instance.init;
var loadResources = instance.loadResources;
var reloadResources = instance.reloadResources;
var use = instance.use;
var changeLanguage = instance.changeLanguage;
var getFixedT = instance.getFixedT;
var t = instance.t;
var exists = instance.exists;
var setDefaultNamespace = instance.setDefaultNamespace;
var hasLoadedNamespace = instance.hasLoadedNamespace;
var loadNamespaces = instance.loadNamespaces;
var loadLanguages = instance.loadLanguages;

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/Trans.js
var import_react3 = __toESM(require_react(), 1);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/TransWithoutContext.js
var import_react = __toESM(require_react(), 1);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/utils.js
var warn = (i18n, code, msg, rest) => {
  const args = [msg, {
    code,
    ...rest || {}
  }];
  if (i18n?.services?.logger?.forward) {
    return i18n.services.logger.forward(args, "warn", "react-i18next::", true);
  }
  if (isString2(args[0])) args[0] = `react-i18next:: ${args[0]}`;
  if (i18n?.services?.logger?.warn) {
    i18n.services.logger.warn(...args);
  } else if (console?.warn) {
    console.warn(...args);
  }
};
var alreadyWarned = {};
var warnOnce = (i18n, code, msg, rest) => {
  if (isString2(msg) && alreadyWarned[msg]) return;
  if (isString2(msg)) alreadyWarned[msg] = /* @__PURE__ */ new Date();
  warn(i18n, code, msg, rest);
};
var isString2 = (obj) => typeof obj === "string";

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/unescape.js
var matchHtmlEntity = /&(?:amp|#38|lt|#60|gt|#62|apos|#39|quot|#34|nbsp|#160|copy|#169|reg|#174|hellip|#8230|#x2F|#47);/g;
var htmlEntities = {
  "&amp;": "&",
  "&#38;": "&",
  "&lt;": "<",
  "&#60;": "<",
  "&gt;": ">",
  "&#62;": ">",
  "&apos;": "'",
  "&#39;": "'",
  "&quot;": '"',
  "&#34;": '"',
  "&nbsp;": " ",
  "&#160;": " ",
  "&copy;": "\xA9",
  "&#169;": "\xA9",
  "&reg;": "\xAE",
  "&#174;": "\xAE",
  "&hellip;": "\u2026",
  "&#8230;": "\u2026",
  "&#x2F;": "/",
  "&#47;": "/"
};
var unescapeHtmlEntity = (m) => htmlEntities[m];
var unescape = (text) => text.replace(matchHtmlEntity, unescapeHtmlEntity);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/defaults.js
var defaultOptions = {
  bindI18n: "languageChanged",
  bindI18nStore: "",
  transEmptyNodeValue: "",
  transSupportBasicHtmlNodes: true,
  transWrapTextNodes: "",
  transKeepBasicHtmlNodesFor: ["br", "strong", "i", "p"],
  useSuspense: true,
  unescape,
  transDefaultProps: void 0
};
var setDefaults = (options = {}) => {
  defaultOptions = {
    ...defaultOptions,
    ...options
  };
};

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/i18nInstance.js
var i18nInstance;
var setI18n = (instance2) => {
  i18nInstance = instance2;
};
var getI18n = () => i18nInstance;

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/context.js
var import_react2 = __toESM(require_react(), 1);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/initReactI18next.js
var initReactI18next = {
  type: "3rdParty",
  init(instance2) {
    setDefaults(instance2.options.react);
    setI18n(instance2);
  }
};

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/context.js
var I18nContext = (0, import_react2.createContext)();

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/IcuTrans.js
var import_react6 = __toESM(require_react(), 1);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/IcuTransWithoutContext.js
var import_react5 = __toESM(require_react(), 1);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/IcuTransUtils/TranslationParserError.js
var TranslationParserError = class _TranslationParserError extends Error {
  constructor(message, position, translationString) {
    super(message);
    this.name = "TranslationParserError";
    this.position = position;
    this.translationString = translationString;
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, _TranslationParserError);
    }
  }
};

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/IcuTransUtils/htmlEntityDecoder.js
var commonEntities = {
  "&nbsp;": "\xA0",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&copy;": "\xA9",
  "&reg;": "\xAE",
  "&trade;": "\u2122",
  "&hellip;": "\u2026",
  "&ndash;": "\u2013",
  "&mdash;": "\u2014",
  "&lsquo;": "\u2018",
  "&rsquo;": "\u2019",
  "&sbquo;": "\u201A",
  "&ldquo;": "\u201C",
  "&rdquo;": "\u201D",
  "&bdquo;": "\u201E",
  "&dagger;": "\u2020",
  "&Dagger;": "\u2021",
  "&bull;": "\u2022",
  "&prime;": "\u2032",
  "&Prime;": "\u2033",
  "&lsaquo;": "\u2039",
  "&rsaquo;": "\u203A",
  "&sect;": "\xA7",
  "&para;": "\xB6",
  "&middot;": "\xB7",
  "&ensp;": "\u2002",
  "&emsp;": "\u2003",
  "&thinsp;": "\u2009",
  "&euro;": "\u20AC",
  "&pound;": "\xA3",
  "&yen;": "\xA5",
  "&cent;": "\xA2",
  "&curren;": "\xA4",
  "&times;": "\xD7",
  "&divide;": "\xF7",
  "&minus;": "\u2212",
  "&plusmn;": "\xB1",
  "&ne;": "\u2260",
  "&le;": "\u2264",
  "&ge;": "\u2265",
  "&asymp;": "\u2248",
  "&equiv;": "\u2261",
  "&infin;": "\u221E",
  "&int;": "\u222B",
  "&sum;": "\u2211",
  "&prod;": "\u220F",
  "&radic;": "\u221A",
  "&part;": "\u2202",
  "&permil;": "\u2030",
  "&deg;": "\xB0",
  "&micro;": "\xB5",
  "&larr;": "\u2190",
  "&uarr;": "\u2191",
  "&rarr;": "\u2192",
  "&darr;": "\u2193",
  "&harr;": "\u2194",
  "&crarr;": "\u21B5",
  "&lArr;": "\u21D0",
  "&uArr;": "\u21D1",
  "&rArr;": "\u21D2",
  "&dArr;": "\u21D3",
  "&hArr;": "\u21D4",
  "&alpha;": "\u03B1",
  "&beta;": "\u03B2",
  "&gamma;": "\u03B3",
  "&delta;": "\u03B4",
  "&epsilon;": "\u03B5",
  "&zeta;": "\u03B6",
  "&eta;": "\u03B7",
  "&theta;": "\u03B8",
  "&iota;": "\u03B9",
  "&kappa;": "\u03BA",
  "&lambda;": "\u03BB",
  "&mu;": "\u03BC",
  "&nu;": "\u03BD",
  "&xi;": "\u03BE",
  "&omicron;": "\u03BF",
  "&pi;": "\u03C0",
  "&rho;": "\u03C1",
  "&sigma;": "\u03C3",
  "&tau;": "\u03C4",
  "&upsilon;": "\u03C5",
  "&phi;": "\u03C6",
  "&chi;": "\u03C7",
  "&psi;": "\u03C8",
  "&omega;": "\u03C9",
  "&Alpha;": "\u0391",
  "&Beta;": "\u0392",
  "&Gamma;": "\u0393",
  "&Delta;": "\u0394",
  "&Epsilon;": "\u0395",
  "&Zeta;": "\u0396",
  "&Eta;": "\u0397",
  "&Theta;": "\u0398",
  "&Iota;": "\u0399",
  "&Kappa;": "\u039A",
  "&Lambda;": "\u039B",
  "&Mu;": "\u039C",
  "&Nu;": "\u039D",
  "&Xi;": "\u039E",
  "&Omicron;": "\u039F",
  "&Pi;": "\u03A0",
  "&Rho;": "\u03A1",
  "&Sigma;": "\u03A3",
  "&Tau;": "\u03A4",
  "&Upsilon;": "\u03A5",
  "&Phi;": "\u03A6",
  "&Chi;": "\u03A7",
  "&Psi;": "\u03A8",
  "&Omega;": "\u03A9",
  "&Agrave;": "\xC0",
  "&Aacute;": "\xC1",
  "&Acirc;": "\xC2",
  "&Atilde;": "\xC3",
  "&Auml;": "\xC4",
  "&Aring;": "\xC5",
  "&AElig;": "\xC6",
  "&Ccedil;": "\xC7",
  "&Egrave;": "\xC8",
  "&Eacute;": "\xC9",
  "&Ecirc;": "\xCA",
  "&Euml;": "\xCB",
  "&Igrave;": "\xCC",
  "&Iacute;": "\xCD",
  "&Icirc;": "\xCE",
  "&Iuml;": "\xCF",
  "&ETH;": "\xD0",
  "&Ntilde;": "\xD1",
  "&Ograve;": "\xD2",
  "&Oacute;": "\xD3",
  "&Ocirc;": "\xD4",
  "&Otilde;": "\xD5",
  "&Ouml;": "\xD6",
  "&Oslash;": "\xD8",
  "&Ugrave;": "\xD9",
  "&Uacute;": "\xDA",
  "&Ucirc;": "\xDB",
  "&Uuml;": "\xDC",
  "&Yacute;": "\xDD",
  "&THORN;": "\xDE",
  "&szlig;": "\xDF",
  "&agrave;": "\xE0",
  "&aacute;": "\xE1",
  "&acirc;": "\xE2",
  "&atilde;": "\xE3",
  "&auml;": "\xE4",
  "&aring;": "\xE5",
  "&aelig;": "\xE6",
  "&ccedil;": "\xE7",
  "&egrave;": "\xE8",
  "&eacute;": "\xE9",
  "&ecirc;": "\xEA",
  "&euml;": "\xEB",
  "&igrave;": "\xEC",
  "&iacute;": "\xED",
  "&icirc;": "\xEE",
  "&iuml;": "\xEF",
  "&eth;": "\xF0",
  "&ntilde;": "\xF1",
  "&ograve;": "\xF2",
  "&oacute;": "\xF3",
  "&ocirc;": "\xF4",
  "&otilde;": "\xF5",
  "&ouml;": "\xF6",
  "&oslash;": "\xF8",
  "&ugrave;": "\xF9",
  "&uacute;": "\xFA",
  "&ucirc;": "\xFB",
  "&uuml;": "\xFC",
  "&yacute;": "\xFD",
  "&thorn;": "\xFE",
  "&yuml;": "\xFF",
  "&iexcl;": "\xA1",
  "&iquest;": "\xBF",
  "&fnof;": "\u0192",
  "&circ;": "\u02C6",
  "&tilde;": "\u02DC",
  "&OElig;": "\u0152",
  "&oelig;": "\u0153",
  "&Scaron;": "\u0160",
  "&scaron;": "\u0161",
  "&Yuml;": "\u0178",
  "&ordf;": "\xAA",
  "&ordm;": "\xBA",
  "&macr;": "\xAF",
  "&acute;": "\xB4",
  "&cedil;": "\xB8",
  "&sup1;": "\xB9",
  "&sup2;": "\xB2",
  "&sup3;": "\xB3",
  "&frac14;": "\xBC",
  "&frac12;": "\xBD",
  "&frac34;": "\xBE",
  "&spades;": "\u2660",
  "&clubs;": "\u2663",
  "&hearts;": "\u2665",
  "&diams;": "\u2666",
  "&loz;": "\u25CA",
  "&oline;": "\u203E",
  "&frasl;": "\u2044",
  "&weierp;": "\u2118",
  "&image;": "\u2111",
  "&real;": "\u211C",
  "&alefsym;": "\u2135"
};
var entityPattern = new RegExp(Object.keys(commonEntities).map((entity) => entity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
var decodeHtmlEntities = (text) => text.replace(entityPattern, (match) => commonEntities[match]).replace(/&#(\d+);/g, (_, num) => String.fromCharCode(parseInt(num, 10))).replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/IcuTransUtils/tokenizer.js
var tokenize = (translation) => {
  const tokens = [];
  let position = 0;
  let currentText = "";
  const flushText = () => {
    if (currentText) {
      tokens.push({
        type: "Text",
        value: currentText,
        position: position - currentText.length
      });
      currentText = "";
    }
  };
  while (position < translation.length) {
    const char = translation[position];
    if (char === "<") {
      const tagMatch = translation.slice(position).match(/^<(\d+)>/);
      if (tagMatch) {
        flushText();
        tokens.push({
          type: "TagOpen",
          value: tagMatch[0],
          position,
          tagNumber: parseInt(tagMatch[1], 10)
        });
        position += tagMatch[0].length;
      } else {
        const closeTagMatch = translation.slice(position).match(/^<\/(\d+)>/);
        if (closeTagMatch) {
          flushText();
          tokens.push({
            type: "TagClose",
            value: closeTagMatch[0],
            position,
            tagNumber: parseInt(closeTagMatch[1], 10)
          });
          position += closeTagMatch[0].length;
        } else {
          currentText += char;
          position += 1;
        }
      }
    } else {
      currentText += char;
      position += 1;
    }
  }
  flushText();
  return tokens;
};

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/IcuTransUtils/renderTranslation.js
var import_react4 = __toESM(require_react(), 1);
var renderDeclarationNode = (declaration, children, childDeclarations) => {
  const {
    type,
    props = {}
  } = declaration;
  if (props.children && Array.isArray(props.children) && childDeclarations) {
    const {
      children: _childrenToRemove,
      ...propsWithoutChildren
    } = props;
    return import_react4.default.createElement(type, propsWithoutChildren, ...children);
  }
  if (children.length === 0) {
    return import_react4.default.createElement(type, props);
  }
  if (children.length === 1) {
    return import_react4.default.createElement(type, props, children[0]);
  }
  return import_react4.default.createElement(type, props, ...children);
};
var renderTranslation = (translation, declarations = []) => {
  if (!translation) {
    return [];
  }
  const tokens = tokenize(translation);
  const result = [];
  const stack = [];
  const literalTagNumbers = /* @__PURE__ */ new Set();
  const getCurrentDeclarations = () => {
    if (stack.length === 0) {
      return declarations;
    }
    const parentFrame = stack[stack.length - 1];
    if (parentFrame.declaration.props?.children && Array.isArray(parentFrame.declaration.props.children)) {
      return parentFrame.declaration.props.children;
    }
    return parentFrame.declarations;
  };
  tokens.forEach((token) => {
    switch (token.type) {
      case "Text":
        {
          const decoded = decodeHtmlEntities(token.value);
          const targetArray = stack.length > 0 ? stack[stack.length - 1].children : result;
          targetArray.push(decoded);
        }
        break;
      case "TagOpen":
        {
          const {
            tagNumber
          } = token;
          const currentDeclarations = getCurrentDeclarations();
          const declaration = currentDeclarations[tagNumber];
          if (!declaration) {
            literalTagNumbers.add(tagNumber);
            const literalText = `<${tagNumber}>`;
            const targetArray = stack.length > 0 ? stack[stack.length - 1].children : result;
            targetArray.push(literalText);
            break;
          }
          stack.push({
            tagNumber,
            children: [],
            position: token.position,
            declaration,
            declarations: currentDeclarations
          });
        }
        break;
      case "TagClose":
        {
          const {
            tagNumber
          } = token;
          if (literalTagNumbers.has(tagNumber)) {
            const literalText = `</${tagNumber}>`;
            const literalTargetArray = stack.length > 0 ? stack[stack.length - 1].children : result;
            literalTargetArray.push(literalText);
            literalTagNumbers.delete(tagNumber);
            break;
          }
          if (stack.length === 0) {
            throw new TranslationParserError(`Unexpected closing tag </${tagNumber}> at position ${token.position}`, token.position, translation);
          }
          const frame = stack.pop();
          if (frame.tagNumber !== tagNumber) {
            throw new TranslationParserError(`Mismatched tags: expected </${frame.tagNumber}> but got </${tagNumber}> at position ${token.position}`, token.position, translation);
          }
          const element = renderDeclarationNode(frame.declaration, frame.children, frame.declarations);
          const elementTargetArray = stack.length > 0 ? stack[stack.length - 1].children : result;
          elementTargetArray.push(element);
        }
        break;
    }
  });
  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    throw new TranslationParserError(`Unclosed tag <${unclosed.tagNumber}> at position ${unclosed.position}`, unclosed.position, translation);
  }
  return result;
};

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/IcuTransWithoutContext.js
function IcuTransWithoutContext({
  i18nKey,
  defaultTranslation,
  content,
  ns,
  values = {},
  i18n: i18nFromProps,
  t: tFromProps
}) {
  const i18n = i18nFromProps || getI18n();
  if (!i18n) {
    warnOnce(i18n, "NO_I18NEXT_INSTANCE", `IcuTrans: You need to pass in an i18next instance using i18nextReactModule`, {
      i18nKey
    });
    return import_react5.default.createElement(import_react5.default.Fragment, {}, defaultTranslation);
  }
  const t2 = tFromProps || i18n.t?.bind(i18n) || ((k) => k);
  let namespaces = ns || t2.ns || i18n.options?.defaultNS;
  namespaces = isString2(namespaces) ? [namespaces] : namespaces || ["translation"];
  let mergedValues = values;
  if (i18n.options?.interpolation?.defaultVariables) {
    mergedValues = values && Object.keys(values).length > 0 ? {
      ...values,
      ...i18n.options.interpolation.defaultVariables
    } : {
      ...i18n.options.interpolation.defaultVariables
    };
  }
  const translation = t2(i18nKey || defaultTranslation, {
    defaultValue: defaultTranslation,
    ...mergedValues,
    ns: namespaces
  });
  try {
    const rendered = renderTranslation(translation, content);
    return import_react5.default.createElement(import_react5.default.Fragment, {}, ...rendered);
  } catch (error) {
    warn(i18n, "ICU_TRANS_RENDER_ERROR", `IcuTrans component error for key "${i18nKey}": ${error.message}`, {
      i18nKey,
      error
    });
    return import_react5.default.createElement(import_react5.default.Fragment, {}, translation);
  }
}
IcuTransWithoutContext.displayName = "IcuTransWithoutContext";

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/IcuTrans.js
function IcuTrans({
  i18nKey,
  defaultTranslation,
  content,
  ns,
  values = {},
  i18n: i18nFromProps,
  t: tFromProps
}) {
  const {
    i18n: i18nFromContext,
    defaultNS: defaultNSFromContext
  } = (0, import_react6.useContext)(I18nContext) || {};
  const i18n = i18nFromProps || i18nFromContext || getI18n();
  const t2 = tFromProps || i18n?.t.bind(i18n);
  return IcuTransWithoutContext({
    i18nKey,
    defaultTranslation,
    content,
    ns: ns || t2?.ns || defaultNSFromContext || i18n?.options?.defaultNS,
    values,
    i18n,
    t: tFromProps
  });
}
IcuTrans.displayName = "IcuTrans";

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/useTranslation.js
var import_react7 = __toESM(require_react(), 1);
var import_shim = __toESM(require_shim(), 1);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/withTranslation.js
var import_react8 = __toESM(require_react(), 1);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/I18nextProvider.js
var import_react9 = __toESM(require_react(), 1);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/withSSR.js
var import_react11 = __toESM(require_react(), 1);

// ../../../node_modules/.pnpm/react-i18next@17.0.12_i18ne_b907a3286717c510b58267a3ea079823/node_modules/react-i18next/dist/es/useSSR.js
var import_react10 = __toESM(require_react(), 1);

// ../../../node_modules/.pnpm/i18next-browser-languagedetector@8.2.1/node_modules/i18next-browser-languagedetector/dist/esm/i18nextBrowserLanguageDetector.js
var {
  slice,
  forEach
} = [];
function defaults(obj) {
  forEach.call(slice.call(arguments, 1), (source) => {
    if (source) {
      for (const prop in source) {
        if (obj[prop] === void 0) obj[prop] = source[prop];
      }
    }
  });
  return obj;
}
function hasXSS(input) {
  if (typeof input !== "string") return false;
  const xssPatterns = [/<\s*script.*?>/i, /<\s*\/\s*script\s*>/i, /<\s*img.*?on\w+\s*=/i, /<\s*\w+\s*on\w+\s*=.*?>/i, /javascript\s*:/i, /vbscript\s*:/i, /expression\s*\(/i, /eval\s*\(/i, /alert\s*\(/i, /document\.cookie/i, /document\.write\s*\(/i, /window\.location/i, /innerHTML/i];
  return xssPatterns.some((pattern) => pattern.test(input));
}
var fieldContentRegExp = /^[\u0009\u0020-\u007e\u0080-\u00ff]+$/;
var serializeCookie = function(name, val) {
  let options = arguments.length > 2 && arguments[2] !== void 0 ? arguments[2] : {
    path: "/"
  };
  const opt = options;
  const value = encodeURIComponent(val);
  let str = `${name}=${value}`;
  if (opt.maxAge > 0) {
    const maxAge = opt.maxAge - 0;
    if (Number.isNaN(maxAge)) throw new Error("maxAge should be a Number");
    str += `; Max-Age=${Math.floor(maxAge)}`;
  }
  if (opt.domain) {
    if (!fieldContentRegExp.test(opt.domain)) {
      throw new TypeError("option domain is invalid");
    }
    str += `; Domain=${opt.domain}`;
  }
  if (opt.path) {
    if (!fieldContentRegExp.test(opt.path)) {
      throw new TypeError("option path is invalid");
    }
    str += `; Path=${opt.path}`;
  }
  if (opt.expires) {
    if (typeof opt.expires.toUTCString !== "function") {
      throw new TypeError("option expires is invalid");
    }
    str += `; Expires=${opt.expires.toUTCString()}`;
  }
  if (opt.httpOnly) str += "; HttpOnly";
  if (opt.secure) str += "; Secure";
  if (opt.sameSite) {
    const sameSite = typeof opt.sameSite === "string" ? opt.sameSite.toLowerCase() : opt.sameSite;
    switch (sameSite) {
      case true:
        str += "; SameSite=Strict";
        break;
      case "lax":
        str += "; SameSite=Lax";
        break;
      case "strict":
        str += "; SameSite=Strict";
        break;
      case "none":
        str += "; SameSite=None";
        break;
      default:
        throw new TypeError("option sameSite is invalid");
    }
  }
  if (opt.partitioned) str += "; Partitioned";
  return str;
};
var cookie = {
  create(name, value, minutes, domain) {
    let cookieOptions = arguments.length > 4 && arguments[4] !== void 0 ? arguments[4] : {
      path: "/",
      sameSite: "strict"
    };
    if (minutes) {
      cookieOptions.expires = /* @__PURE__ */ new Date();
      cookieOptions.expires.setTime(cookieOptions.expires.getTime() + minutes * 60 * 1e3);
    }
    if (domain) cookieOptions.domain = domain;
    document.cookie = serializeCookie(name, value, cookieOptions);
  },
  read(name) {
    const nameEQ = `${name}=`;
    const ca = document.cookie.split(";");
    for (let i = 0; i < ca.length; i++) {
      let c = ca[i];
      while (c.charAt(0) === " ") c = c.substring(1, c.length);
      if (c.indexOf(nameEQ) === 0) return c.substring(nameEQ.length, c.length);
    }
    return null;
  },
  remove(name, domain) {
    this.create(name, "", -1, domain);
  }
};
var cookie$1 = {
  name: "cookie",
  // Deconstruct the options object and extract the lookupCookie property
  lookup(_ref) {
    let {
      lookupCookie
    } = _ref;
    if (lookupCookie && typeof document !== "undefined") {
      return cookie.read(lookupCookie) || void 0;
    }
    return void 0;
  },
  // Deconstruct the options object and extract the lookupCookie, cookieMinutes, cookieDomain, and cookieOptions properties
  cacheUserLanguage(lng, _ref2) {
    let {
      lookupCookie,
      cookieMinutes,
      cookieDomain,
      cookieOptions
    } = _ref2;
    if (lookupCookie && typeof document !== "undefined") {
      cookie.create(lookupCookie, lng, cookieMinutes, cookieDomain, cookieOptions);
    }
  }
};
var querystring = {
  name: "querystring",
  // Deconstruct the options object and extract the lookupQuerystring property
  lookup(_ref) {
    let {
      lookupQuerystring
    } = _ref;
    let found;
    if (typeof window !== "undefined") {
      let {
        search
      } = window.location;
      if (!window.location.search && window.location.hash?.indexOf("?") > -1) {
        search = window.location.hash.substring(window.location.hash.indexOf("?"));
      }
      const query = search.substring(1);
      const params = query.split("&");
      for (let i = 0; i < params.length; i++) {
        const pos = params[i].indexOf("=");
        if (pos > 0) {
          const key = params[i].substring(0, pos);
          if (key === lookupQuerystring) {
            found = params[i].substring(pos + 1);
          }
        }
      }
    }
    return found;
  }
};
var hash = {
  name: "hash",
  // Deconstruct the options object and extract the lookupHash property and the lookupFromHashIndex property
  lookup(_ref) {
    let {
      lookupHash,
      lookupFromHashIndex
    } = _ref;
    let found;
    if (typeof window !== "undefined") {
      const {
        hash: hash2
      } = window.location;
      if (hash2 && hash2.length > 2) {
        const query = hash2.substring(1);
        if (lookupHash) {
          const params = query.split("&");
          for (let i = 0; i < params.length; i++) {
            const pos = params[i].indexOf("=");
            if (pos > 0) {
              const key = params[i].substring(0, pos);
              if (key === lookupHash) {
                found = params[i].substring(pos + 1);
              }
            }
          }
        }
        if (found) return found;
        if (!found && lookupFromHashIndex > -1) {
          const language = hash2.match(/\/([a-zA-Z-]*)/g);
          if (!Array.isArray(language)) return void 0;
          const index2 = typeof lookupFromHashIndex === "number" ? lookupFromHashIndex : 0;
          return language[index2]?.replace("/", "");
        }
      }
    }
    return found;
  }
};
var hasLocalStorageSupport = null;
var localStorageAvailable = () => {
  if (hasLocalStorageSupport !== null) return hasLocalStorageSupport;
  try {
    hasLocalStorageSupport = typeof window !== "undefined" && window.localStorage !== null;
    if (!hasLocalStorageSupport) {
      return false;
    }
    const testKey = "i18next.translate.boo";
    window.localStorage.setItem(testKey, "foo");
    window.localStorage.removeItem(testKey);
  } catch (e) {
    hasLocalStorageSupport = false;
  }
  return hasLocalStorageSupport;
};
var localStorage2 = {
  name: "localStorage",
  // Deconstruct the options object and extract the lookupLocalStorage property
  lookup(_ref) {
    let {
      lookupLocalStorage
    } = _ref;
    if (lookupLocalStorage && localStorageAvailable()) {
      return window.localStorage.getItem(lookupLocalStorage) || void 0;
    }
    return void 0;
  },
  // Deconstruct the options object and extract the lookupLocalStorage property
  cacheUserLanguage(lng, _ref2) {
    let {
      lookupLocalStorage
    } = _ref2;
    if (lookupLocalStorage && localStorageAvailable()) {
      window.localStorage.setItem(lookupLocalStorage, lng);
    }
  }
};
var hasSessionStorageSupport = null;
var sessionStorageAvailable = () => {
  if (hasSessionStorageSupport !== null) return hasSessionStorageSupport;
  try {
    hasSessionStorageSupport = typeof window !== "undefined" && window.sessionStorage !== null;
    if (!hasSessionStorageSupport) {
      return false;
    }
    const testKey = "i18next.translate.boo";
    window.sessionStorage.setItem(testKey, "foo");
    window.sessionStorage.removeItem(testKey);
  } catch (e) {
    hasSessionStorageSupport = false;
  }
  return hasSessionStorageSupport;
};
var sessionStorage = {
  name: "sessionStorage",
  lookup(_ref) {
    let {
      lookupSessionStorage
    } = _ref;
    if (lookupSessionStorage && sessionStorageAvailable()) {
      return window.sessionStorage.getItem(lookupSessionStorage) || void 0;
    }
    return void 0;
  },
  cacheUserLanguage(lng, _ref2) {
    let {
      lookupSessionStorage
    } = _ref2;
    if (lookupSessionStorage && sessionStorageAvailable()) {
      window.sessionStorage.setItem(lookupSessionStorage, lng);
    }
  }
};
var navigator$1 = {
  name: "navigator",
  lookup(options) {
    const found = [];
    if (typeof navigator !== "undefined") {
      const {
        languages,
        userLanguage,
        language
      } = navigator;
      if (languages) {
        for (let i = 0; i < languages.length; i++) {
          found.push(languages[i]);
        }
      }
      if (userLanguage) {
        found.push(userLanguage);
      }
      if (language) {
        found.push(language);
      }
    }
    return found.length > 0 ? found : void 0;
  }
};
var htmlTag = {
  name: "htmlTag",
  // Deconstruct the options object and extract the htmlTag property
  lookup(_ref) {
    let {
      htmlTag: htmlTag2
    } = _ref;
    let found;
    const internalHtmlTag = htmlTag2 || (typeof document !== "undefined" ? document.documentElement : null);
    if (internalHtmlTag && typeof internalHtmlTag.getAttribute === "function") {
      found = internalHtmlTag.getAttribute("lang");
    }
    return found;
  }
};
var path = {
  name: "path",
  // Deconstruct the options object and extract the lookupFromPathIndex property
  lookup(_ref) {
    let {
      lookupFromPathIndex
    } = _ref;
    if (typeof window === "undefined") return void 0;
    const language = window.location.pathname.match(/\/([a-zA-Z-]*)/g);
    if (!Array.isArray(language)) return void 0;
    const index2 = typeof lookupFromPathIndex === "number" ? lookupFromPathIndex : 0;
    return language[index2]?.replace("/", "");
  }
};
var subdomain = {
  name: "subdomain",
  lookup(_ref) {
    let {
      lookupFromSubdomainIndex
    } = _ref;
    const internalLookupFromSubdomainIndex = typeof lookupFromSubdomainIndex === "number" ? lookupFromSubdomainIndex + 1 : 1;
    const language = typeof window !== "undefined" && window.location?.hostname?.match(/^(\w{2,5})\.(([a-z0-9-]{1,63}\.[a-z]{2,6})|localhost)/i);
    if (!language) return void 0;
    return language[internalLookupFromSubdomainIndex];
  }
};
var canCookies = false;
try {
  document.cookie;
  canCookies = true;
} catch (e) {
}
var order = ["querystring", "cookie", "localStorage", "sessionStorage", "navigator", "htmlTag"];
if (!canCookies) order.splice(1, 1);
var getDefaults2 = () => ({
  order,
  lookupQuerystring: "lng",
  lookupCookie: "i18next",
  lookupLocalStorage: "i18nextLng",
  lookupSessionStorage: "i18nextLng",
  // cache user language
  caches: ["localStorage"],
  excludeCacheFor: ["cimode"],
  // cookieMinutes: 10,
  // cookieDomain: 'myDomain'
  convertDetectedLanguage: (l) => l
});
var Browser = class {
  constructor(services) {
    let options = arguments.length > 1 && arguments[1] !== void 0 ? arguments[1] : {};
    this.type = "languageDetector";
    this.detectors = {};
    this.init(services, options);
  }
  init() {
    let services = arguments.length > 0 && arguments[0] !== void 0 ? arguments[0] : {
      languageUtils: {}
    };
    let options = arguments.length > 1 && arguments[1] !== void 0 ? arguments[1] : {};
    let i18nOptions = arguments.length > 2 && arguments[2] !== void 0 ? arguments[2] : {};
    this.services = services;
    this.options = defaults(options, this.options || {}, getDefaults2());
    if (typeof this.options.convertDetectedLanguage === "string" && this.options.convertDetectedLanguage.indexOf("15897") > -1) {
      this.options.convertDetectedLanguage = (l) => l.replace("-", "_");
    }
    if (this.options.lookupFromUrlIndex) this.options.lookupFromPathIndex = this.options.lookupFromUrlIndex;
    this.i18nOptions = i18nOptions;
    this.addDetector(cookie$1);
    this.addDetector(querystring);
    this.addDetector(localStorage2);
    this.addDetector(sessionStorage);
    this.addDetector(navigator$1);
    this.addDetector(htmlTag);
    this.addDetector(path);
    this.addDetector(subdomain);
    this.addDetector(hash);
  }
  addDetector(detector) {
    this.detectors[detector.name] = detector;
    return this;
  }
  detect() {
    let detectionOrder = arguments.length > 0 && arguments[0] !== void 0 ? arguments[0] : this.options.order;
    let detected = [];
    detectionOrder.forEach((detectorName) => {
      if (this.detectors[detectorName]) {
        let lookup = this.detectors[detectorName].lookup(this.options);
        if (lookup && typeof lookup === "string") lookup = [lookup];
        if (lookup) detected = detected.concat(lookup);
      }
    });
    detected = detected.filter((d) => d !== void 0 && d !== null && !hasXSS(d)).map((d) => this.options.convertDetectedLanguage(d));
    if (this.services && this.services.languageUtils && this.services.languageUtils.getBestMatchFromCodes) return detected;
    return detected.length > 0 ? detected[0] : null;
  }
  cacheUserLanguage(lng) {
    let caches = arguments.length > 1 && arguments[1] !== void 0 ? arguments[1] : this.options.caches;
    if (!caches) return;
    if (this.options.excludeCacheFor && this.options.excludeCacheFor.indexOf(lng) > -1) return;
    caches.forEach((cacheName) => {
      if (this.detectors[cacheName]) this.detectors[cacheName].cacheUserLanguage(lng, this.options);
    });
  }
};
Browser.type = "languageDetector";

// ../web-app/src/i18n/locales/zh-CN.json
var zh_CN_default = {
  app_name: "\u6D1B\u5955\u5BF9\u6218",
  nav_showdown: "Showdown",
  nav_tools: "\u5DE5\u5177",
  nav_party: "\u961F\u4F0D",
  nav_profile: "\u6211\u7684",
  back: "\u8FD4\u56DE",
  search_hint: "\u652F\u6301\u591A\u8BCD\u3001\u6A21\u7CCA\u641C\u7D22",
  search: "\u641C\u7D22",
  clear_search: "\u6E05\u9664\u641C\u7D22",
  clear_filters: "\u6E05\u9664\u7B5B\u9009",
  retry: "\u91CD\u8BD5",
  refresh: "\u5237\u65B0",
  route_error_boundary_title: "\u9875\u9762\u51FA\u9519\u4E86\uFF0C\u8BF7\u91CD\u8F7D\u91CD\u8BD5",
  route_error_boundary_reload: "\u91CD\u8F7D\u9875\u9762",
  close: "\u5173\u95ED",
  cancel: "\u53D6\u6D88",
  confirm: "\u786E\u8BA4",
  loading: "\u52A0\u8F7D\u4E2D\u2026",
  count_format: "\u5171 {{count}} \u4E2A",
  count_format_one: "\u5171 {{count}} \u4E2A",
  count_format_other: "\u5171 {{count}} \u4E2A",
  coming_soon: "\u656C\u8BF7\u671F\u5F85",
  view_all: "\u67E5\u770B\u5168\u90E8",
  settings: "\u8BBE\u7F6E",
  settings_update: "\u66F4\u65B0",
  settings_check_update: "\u68C0\u67E5\u5E94\u7528\u4E0E\u6570\u636E\u66F4\u65B0",
  settings_check_update_desc: "\u624B\u52A8\u68C0\u67E5 APK \u5F3A\u66F4\u4E0E\u6570\u636E\u70ED\u66F4",
  settings_check_update_action: "\u68C0\u67E5\u66F4\u65B0",
  settings_analytics: "\u5BF9\u5C40\u5206\u6790",
  settings_season_overview: "\u8D5B\u5B63\u603B\u89C8",
  settings_season_desc: "\u7CBE\u7075\u4F7F\u7528\u7387 / \u70ED\u95E8\u9635\u5BB9 / \u5BF9\u4F4D\u80DC\u7387",
  settings_login_required: "\u767B\u5F55\u540E\u53EF\u67E5\u770B\u5BF9\u5C40\u5206\u6790\u6570\u636E",
  settings_storage: "\u5B58\u50A8",
  settings_clear_cache: "\u6E05\u7406\u7F13\u5B58",
  settings_clear_action: "\u6E05\u7406",
  settings_battle: "\u6218\u6597\u8BBE\u7F6E",
  settings_about_ai_opponent: "\u5173\u4E8E AI \u5BF9\u624B",
  settings_ai_info_mcts: "AI \u5BF9\u624B\u4F7F\u7528 MCTS \u8499\u7279\u5361\u6D1B\u6811\u641C\u7D22\u7B97\u6CD5\u51B3\u7B56",
  settings_ai_info_experience: "\u5BF9\u6218\u4F53\u9A8C\u4E0E\u4EBA\u7C7B\u73A9\u5BB6\u5B8C\u5168\u4E00\u81F4\uFF0C\u7ED3\u7B97\u6B63\u5E38\u8BA1\u5206",
  settings_ai_info_speed: "AI \u6BCF\u56DE\u5408\u601D\u8003\u7EA6 2 \u79D2\uFF0C\u4E0D\u4F1A\u8BA9\u4F60\u7B49\u5F85\u592A\u4E45",
  settings_ai_info_offline: "\u5173\u95ED\u540E\u4EC5\u5339\u914D\u4EBA\u7C7B\uFF0C\u9AD8\u5CF0\u671F\u5916\u53EF\u80FD\u9700\u8981\u66F4\u957F\u7B49\u5F85",
  settings_allow_ai: "\u5141\u8BB8\u5339\u914D AI \u5BF9\u624B",
  settings_allow_ai_on: "\u5F00\u542F\u540E\uFF0C\u5339\u914D\u7B49\u5F85\u671F\u95F4\u53EF\u81EA\u52A8\u5F00\u59CB\u5BF9\u5C40",
  settings_allow_ai_off: "\u4EC5\u5339\u914D\u4EBA\u7C7B\u73A9\u5BB6\uFF0C\u53EF\u80FD\u9700\u8981\u7B49\u5F85\u66F4\u957F\u65F6\u95F4",
  settings_accept_challenge: "\u63A5\u6536\u5BF9\u6218\u6311\u6218",
  settings_challenge_on: "\u5728\u7EBF\u65F6\u63A5\u6536\u5176\u4ED6\u73A9\u5BB6\u7684\u5BF9\u6218\u9080\u8BF7",
  settings_challenge_off: "\u5DF2\u5173\u95ED\uFF0C\u4E0D\u4F1A\u6536\u5230\u300C\u795E\u79D8\u4EBA\u300D\u5BF9\u6218\u5F39\u7A97",
  settings_display: "\u663E\u793A\u8BBE\u7F6E",
  settings_theme: "\u4E3B\u9898\u6A21\u5F0F",
  theme_light: "\u6D45\u8272",
  theme_dark: "\u6DF1\u8272",
  theme_system: "\u8DDF\u968F\u7CFB\u7EDF",
  settings_animation: "\u52A8\u753B\u6548\u679C",
  settings_language: "\u8BED\u8A00",
  language_chinese: "\u4E2D\u6587",
  language_english: "English",
  settings_privacy: "\u9690\u79C1\u8BBE\u7F6E",
  settings_hide_leaderboard: "\u9690\u85CF\u6392\u884C\u699C\u4FE1\u606F",
  settings_hide_leaderboard_desc: "\u5F00\u542F\u540E\uFF0C\u60A8\u7684\u5934\u50CF\u548C\u6635\u79F0\u5C06\u4E0D\u4F1A\u5728\u6392\u884C\u699C\u4E2D\u663E\u793A",
  settings_hide_leaderboard_off: "\u5173\u95ED\u65F6\u6392\u884C\u699C\u5C55\u793A\u60A8\u7684\u5934\u50CF\u548C\u6635\u79F0",
  settings_remember_password: "\u8BB0\u4F4F\u5BC6\u7801",
  settings_remember_password_desc: "\u5173\u95ED\u540E\u6E05\u9664\u5DF2\u8BB0\u4F4F\u7684\u767B\u5F55\u7528\u6237\u540D\uFF08\u660E\u6587\u5BC6\u7801\u4ECE\u4E0D\u843D\u76D8\uFF09",
  settings_feedback_screenshot: "\u53CD\u9988/\u622A\u56FE\u4E0A\u9001",
  settings_feedback_screenshot_desc: "\u5173\u95ED\u540E\u63D0\u4EA4\u53CD\u9988\u4E0D\u518D\u9644\u5E26\u622A\u56FE\u8BC6\u522B\u529F\u80FD\u5F00\u53D1\u4E2D",
  settings_privacy_policy: "\u9690\u79C1\u653F\u7B56",
  settings_share: "\u5206\u4EAB",
  settings_share_bg: "\u5206\u4EAB\u80CC\u666F\u56FE",
  settings_share_bg_default: "\u4F7F\u7528\u9ED8\u8BA4\u80CC\u666F",
  privacy_syncing: "\u540C\u6B65\u4E2D\u2026",
  privacy_consented: "\u5DF2\u540C\u610F\uFF1A\u4E0A\u4F20\u8131\u654F\u5BF9\u5C40\u7EDF\u8BA1\u4E0E\u9010\u56DE\u5408\u6570\u636E\uFF0C\u53EF\u70B9\u51FB\u67E5\u770B/\u64A4\u56DE",
  privacy_not_consented: "\u672A\u540C\u610F\uFF1A\u5BF9\u5C40\u6570\u636E\u4E0D\u4F1A\u4E0A\u4F20",
  privacy_status_syncing: "\u5F53\u524D\u72B6\u6001\uFF1A\u540C\u6B65\u4E2D\u2026",
  privacy_status_consented: "\u5F53\u524D\u72B6\u6001\uFF1A\u5DF2\u540C\u610F",
  privacy_status_not_consented: "\u5F53\u524D\u72B6\u6001\uFF1A\u672A\u540C\u610F",
  privacy_dialog_title: "\u9690\u79C1\u653F\u7B56",
  privacy_dialog_desc: "\u4E3A\u6539\u8FDB\u6E38\u620F\u4F53\u9A8C\u4E0E AI \u5BF9\u6218\u6C34\u5E73\uFF0C\u7ECF\u60A8\u540C\u610F\u540E\uFF0C\u672C\u5E94\u7528\u4F1A\u4E0A\u4F20\uFF1A\n\\u2022 \u8131\u654F\u540E\u7684\u5BF9\u5C40\u7EDF\u8BA1\u4E0E\u9010\u56DE\u5408\u64CD\u4F5C\u6570\u636E\n\\u2022 \u4EC5\u7528\u4E8E AI \u8BAD\u7EC3\u4E0E\u5E73\u8861\u6027\u5206\u6790\uFF0C\u4E0D\u4F1A\u5173\u8054\u4E2A\u4EBA\u8EAB\u4EFD\n\u60A8\u53EF\u5728\u4EFB\u610F\u65F6\u523B\u64A4\u56DE\u540C\u610F\uFF0C\u64A4\u56DE\u540E\u7ACB\u5373\u505C\u6B62\u4E0A\u4F20\uFF1B\u64A4\u56DE\u524D\u5DF2\u540C\u610F\u671F\u95F4\u4EA7\u751F\u7684\u6570\u636E\u5C06\u4FDD\u7559\u7528\u4E8E\u7EDF\u8BA1\u805A\u5408\u3002",
  privacy_revoke: "\u64A4\u56DE\u540C\u610F",
  privacy_revoke_success: "\u5DF2\u64A4\u56DE\u540C\u610F\uFF0C\u5BF9\u5C40\u6570\u636E\u5C06\u4E0D\u518D\u4E0A\u4F20",
  privacy_revoke_fail: "\u64A4\u56DE\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  privacy_agree: "\u540C\u610F\u300A\u9690\u79C1\u653F\u7B56\u300B",
  privacy_agree_success: "\u5DF2\u540C\u610F\u300A\u9690\u79C1\u653F\u7B56\u300B\uFF0C\u5F00\u59CB\u4E0A\u4F20\u5BF9\u5C40\u6570\u636E",
  privacy_agree_fail: "\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  privacy_status_syncing_text: "\u5F53\u524D\u72B6\u6001\uFF1A\u540C\u6B65\u4E2D\u2026",
  privacy_status_consented_text: "\u5F53\u524D\u72B6\u6001\uFF1A\u5DF2\u540C\u610F",
  privacy_status_not_consented_text: "\u5F53\u524D\u72B6\u6001\uFF1A\u672A\u540C\u610F",
  privacy_dialog_desc_text: "\u4E3A\u6539\u8FDB\u6E38\u620F\u4F53\u9A8C\u4E0E AI \u5BF9\u6218\u6C34\u5E73\uFF0C\u7ECF\u60A8\u540C\u610F\u540E\uFF0C\u672C\u5E94\u7528\u4F1A\u4E0A\u4F20\uFF1A\n\u2022 \u8131\u654F\u5BF9\u5C40\u7EDF\u8BA1\uFF08\u7CBE\u7075\u4F7F\u7528\u4E0E\u80DC\u8D1F\uFF0C\u4E0D\u542B\u53EF\u8BC6\u522B\u4E2A\u4EBA\u8EAB\u4EFD\u5B57\u6BB5\uFF09\uFF1B\n\u2022 \u9010\u56DE\u5408\u51B3\u7B56\u6570\u636E\uFF08\u7528\u4E8E AI \u8BAD\u7EC3\u4E0E\u5206\u6790\uFF09\u3002\n\n\u60A8\u53EF\u5728\u4EFB\u610F\u65F6\u523B\u64A4\u56DE\u540C\u610F\uFF0C\u64A4\u56DE\u540E\u7ACB\u5373\u505C\u6B62\u4E0A\u4F20\uFF1B\u64A4\u56DE\u524D\u5DF2\u540C\u610F\u671F\u95F4\u4EA7\u751F\u7684\u6570\u636E\u5C06\u4FDD\u7559\u7528\u4E8E\u7EDF\u8BA1\u805A\u5408\u3002",
  privacy_loading: "\u52A0\u8F7D\u4E2D\u2026",
  showdown_messages: "\u6D88\u606F",
  showdown_self_battle: "\u5DE6\u53F3\u4E92\u640F",
  showdown_self_battle_desc: "\u63A7\u5236\u53CC\u65B9\u6A21\u62DF\u6218\u6597",
  showdown_assistant: "\u6218\u6597\u52A9\u624B",
  showdown_assistant_desc: "\u901F\u5EA6\u7EBF / \u6027\u683CIV\u63A8\u65AD / \u9996\u53D1\u63A8\u8350\u5206\u6790",
  showdown_analytics: "\u5BF9\u5C40\u5206\u6790",
  showdown_analytics_desc: "\u7CBE\u7075\u4F7F\u7528\u7387 / \u70ED\u95E8\u9635\u5BB9 / \u5BF9\u4F4D\u80DC\u7387",
  showdown_custom_room: "\u81EA\u5EFA\u623F\u95F4",
  showdown_select_mode: "\u9009\u62E9\u5BF9\u6218\u6A21\u5F0F",
  showdown_start_match: "\u5F00\u59CB\u5339\u914D",
  showdown_no_articles: "\u6682\u65E0\u6587\u7AE0",
  showdown_no_title: "\u65E0\u6807\u9898\u6587\u7AE0",
  showdown_random_pet: "\u968F\u673A\u7CBE\u7075",
  showdown_unnamed_team: "\u672A\u547D\u540D\u961F\u4F0D",
  showdown_edit_team: "\u7F16\u8F91\u5F53\u524D\u9635\u5BB9",
  showdown_switch_team: "\u5207\u6362\u9635\u5BB9",
  showdown_new_team: "\u65B0\u5EFA",
  showdown_no_team: "\u6682\u672A\u9009\u62E9\u9635\u5BB9,\u70B9\u51FB\u521B\u5EFA\u6216\u9009\u62E9",
  showdown_need_login: "\u5728\u7EBF\u5BF9\u6218\u9700\u8981\u767B\u5F55\u8D26\u53F7\u540E\u624D\u80FD\u4F7F\u7528",
  showdown_select_team_first: "\u8BF7\u5148\u9009\u62E9\u4E00\u652F\u51FA\u6218\u9635\u5BB9",
  showdown_no_team_hint: '\u6682\u65E0\u961F\u4F0D\uFF0C\u8BF7\u5148\u5728\\"\u961F\u4F0D\\"\u4E2D\u521B\u5EFA',
  showdown_resonance_format: "\u5171\u9E23\uFF1A{{resonance}}",
  showdown_no_resonance: "\u65E0\u5171\u9E23\u9B54\u6CD5",
  showdown_mode_66_single: "66\u5355\u6253",
  showdown_mode_66_double: "66\u53CC\u6253",
  showdown_mode_custom_room: "\u81EA\u5EFA\u623F\u95F4",
  showdown_mode_ai_battle: "AI\u5BF9\u6218",
  showdown_pet_count_format: "{{count}}\u53EA\u7CBE\u7075 \xB7 {{note}}",
  pet_sort_pokedex_asc: "\u56FE\u9274\u2191",
  pet_sort_pokedex_desc: "\u56FE\u9274\u2193",
  pet_sort_name_asc: "\u540D\u79F0\u2191",
  pet_sort_name_desc: "\u540D\u79F0\u2193",
  pet_sort_total_desc: "\u79CD\u65CF\u503C\u2193",
  pet_sort_hp_desc: "HP\u2193",
  pet_sort_attack_desc: "\u7269\u653B\u2193",
  pet_sort_magic_attack_desc: "\u9B54\u653B\u2193",
  pet_sort_defense_desc: "\u7269\u9632\u2193",
  pet_sort_magic_defense_desc: "\u9B54\u9632\u2193",
  pet_sort_speed_desc: "\u901F\u5EA6\u2193",
  pet_sort_effective_default_desc: "\u6709\u6548\u2193",
  pet_sort_effective_attack_desc: "\u6709\u6548\xB7\u7269\u653B\u2193",
  pet_sort_effective_magic_attack_desc: "\u6709\u6548\xB7\u7279\u653B\u2193",
  pet_sort_effective_defense_desc: "\u6709\u6548\xB7\u7269\u9632\u2193",
  pet_sort_effective_magic_defense_desc: "\u6709\u6548\xB7\u9B54\u9632\u2193",
  pet_sort_star_value_desc: "\u661F\u503C\u2193",
  pet_sort_review_price_desc: "\u4F30\u4EF7\u2193",
  pet_feature_any: "\u4E0D\u9650",
  pet_feature_no_evolution: "\u4E0D\u53EF\u8FDB\u5316",
  pet_feature_highest: "\u6700\u9AD8\u9636",
  pet_feature_multi_form: "\u591A\u5F62\u6001",
  pet_feature_branch: "\u5206\u652F\u8FDB\u5316",
  pet_feature_leader: "\u9996\u9886\u5316",
  pet_list_full_format: "\u4E34\u65F6\u9635\u5BB9\u5DF2\u6EE1\uFF08{{current}}/{{max}}\uFF09",
  skill_sort_name: "\u540D\u79F0",
  skill_sort_power: "\u5A01\u529B",
  skill_sort_cost: "\u80FD\u8017",
  profile_brand_subtitle: "Loy Showdown \xB7 \u6D1B\u5955\u5BF9\u6218\u5E73\u53F0 v{{version}}",
  edit_profile_title: "\u7F16\u8F91\u8D44\u6599",
  edit_profile_save: "\u4FDD\u5B58",
  edit_profile_username: "\u7528\u6237\u540D",
  edit_profile_username_hint: "\u8BBE\u7F6E\u4F60\u7684\u7528\u6237\u540D",
  edit_profile_username_rule: "3-20 \u4F4D\uFF0C\u4EC5\u542B\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u4E0B\u5212\u7EBF\u6216\u4E2D\u6587",
  edit_profile_new_avatar: "\u65B0\u5934\u50CF",
  edit_profile_avatar: "\u5934\u50CF",
  edit_profile_change_avatar: "\u66F4\u6362\u5934\u50CF",
  edit_profile_change_avatar_hint: "\u70B9\u51FB\u66F4\u6362\u5934\u50CF",
  edit_profile_signature: "\u4E2A\u6027\u7B7E\u540D",
  edit_profile_signature_hint: "\u5199\u70B9\u4EC0\u4E48\u4ECB\u7ECD\u81EA\u5DF1\u5427",
  edit_profile_username_invalid: "\u7528\u6237\u540D\u9700 3-20 \u4F4D\uFF0C\u4EC5\u542B\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u4E0B\u5212\u7EBF\u6216\u4E2D\u6587",
  edit_profile_no_change: "\u8D44\u6599\u65E0\u53D8\u66F4",
  edit_profile_privacy_title: "\u9690\u79C1\u8BBE\u7F6E",
  edit_profile_privacy_followers: "\u7C89\u4E1D\u5217\u8868\u53EF\u89C1",
  edit_profile_privacy_followers_on: "\u6240\u6709\u4EBA\u53EF\u67E5\u770B\u4F60\u7684\u7C89\u4E1D\u5217\u8868",
  edit_profile_privacy_followers_off: "\u4EC5\u81EA\u5DF1\u53EF\u67E5\u770B\u7C89\u4E1D\u5217\u8868",
  edit_profile_privacy_following: "\u5173\u6CE8\u5217\u8868\u53EF\u89C1",
  edit_profile_privacy_following_on: "\u6240\u6709\u4EBA\u53EF\u67E5\u770B\u4F60\u7684\u5173\u6CE8\u5217\u8868",
  edit_profile_privacy_following_off: "\u4EC5\u81EA\u5DF1\u53EF\u67E5\u770B\u5173\u6CE8\u5217\u8868",
  edit_profile_privacy_profile_visible: "\u4E3B\u9875\u53EF\u89C1\u6027",
  edit_profile_privacy_public: "\u516C\u5F00",
  edit_profile_privacy_private: "\u79C1\u5BC6",
  edit_profile_privacy_public_hint: "\u6240\u6709\u4EBA\u53EF\u89C1",
  edit_profile_privacy_private_hint: "\u4EC5\u81EA\u5DF1\u53EF\u89C1",
  edit_profile_privacy_local_note: "\u9690\u79C1\u8BBE\u7F6E\u6682\u5B58\u672C\u673A\uFF08\u670D\u52A1\u7AEF\u540C\u6B65\u672A\u63A5\u5165\uFF0C\u66F4\u6362\u8BBE\u5907\u9700\u91CD\u8BBE\uFF09",
  edit_profile_avatar_too_large: "\u56FE\u7247\u5927\u5C0F\u4E0D\u80FD\u8D85\u8FC7 2MB",
  edit_profile_avatar_updated: "\u5934\u50CF\u5DF2\u66F4\u65B0",
  edit_profile_avatar_read_failed: "\u65E0\u6CD5\u8BFB\u53D6\u56FE\u7247\uFF0C\u8BF7\u91CD\u8BD5",
  config_title: "\u961F\u4F0D",
  config_pet_tab: "\u7CBE\u7075\u914D\u7F6E",
  config_team_tab: "\u9635\u5BB9\u914D\u7F6E",
  config_plaza_tab: "\u9635\u5BB9\u5E7F\u573A",
  config_pet_desc: "\u7BA1\u7406\u7CBE\u7075\u517B\u6210\u914D\u7F6E\uFF08\u6027\u683C/\u8840\u8109/\u6280\u80FD/\u4E2A\u4F53\u503C\uFF09",
  config_pet_enter: "\u8FDB\u5165\u7CBE\u7075\u914D\u7F6E",
  config_plaza_desc: "\u6D4F\u89C8\u73A9\u5BB6\u5206\u4EAB\u7684\u516C\u5F00\u9635\u5BB9\u914D\u7F6E",
  config_plaza_enter: "\u8FDB\u5165\u9635\u5BB9\u5E7F\u573A",
  config_new_team: "\u65B0\u5EFA / \u7F16\u8F91\u961F\u4F0D",
  config_no_team: "\u6682\u65E0\u961F\u4F0D",
  config_no_team_desc: "\u70B9\u51FB\u4E0A\u65B9\u6309\u94AE\u521B\u5EFA\u4F60\u7684\u7B2C\u4E00\u652F\u961F\u4F0D",
  config_team_filled: "\u5DF2\u914D\u7F6E {{count}} / 6 \u53EA\u7CBE\u7075",
  tools_title: "\u5DE5\u5177",
  tools_pet_dex: "\u7CBE\u7075\u56FE\u9274",
  tools_pet_dex_desc: "\u6309\u56FE\u9274\u53F7\u6D4F\u89C8\u6240\u6709\u7CBE\u7075\u53CA\u5F62\u6001",
  tools_skill_dex: "\u6280\u80FD\u56FE\u9274",
  tools_skill_dex_desc: "\u6D4F\u89C8\u6240\u6709\u6280\u80FD\u8BE6\u60C5\u4E0E\u5C5E\u6027\u514B\u5236",
  tools_trait_dex: "\u7279\u6027",
  tools_hub_search_hint: "\u652F\u6301\u591A\u8BCD\u3001\u6A21\u7CCA\u641C\u7D22\uFF08\u7CBE\u7075 / \u7279\u6027 / \u6280\u80FD\uFF09",
  tools_calculator: "\u8BA1\u7B97\u5668",
  tools_calculator_desc: "\u53CC\u65B9\u7CBE\u7075\u914D\u7F6E\uFF0C\u81EA\u52A8\u8BA1\u7B97\u4F24\u5BB3",
  tools_speed_ranking: "\u901F\u5EA6\u7EBF",
  tools_speed_ranking_desc: "\u7CBE\u7075\u901F\u5EA6\u6392\u884C\uFF0C\u540C\u901F\u5EA6\u5206\u7EC4\u5C55\u793A",
  tools_type_chart: "\u5C5E\u6027\u514B\u5236\u8868",
  tools_type_chart_desc: "\u5C5E\u6027\u514B\u5236\u5173\u7CFB\u67E5\u8BE2\u4E0E\u5B8C\u6574\u77E9\u9635",
  tools_transmission: "\u4F20\u52A8\u6A21\u62DF",
  tools_transmission_desc: "\u6A21\u62DF\u6280\u80FD\u4F20\u52A8\u673A\u5236\uFF0C\u67E5\u770B\u4F4D\u7F6E\u53D8\u5316",
  tools_terms: "\u6548\u679C\u540D\u8BCD",
  tools_terms_desc: "\u5370\u8BB0\u3001\u589E\u76CA\u3001\u51CF\u76CA\u3001\u5929\u6C14\u7B49\u540D\u8BCD\u89E3\u91CA",
  tools_data: "\u6570\u636E",
  tools_data_desc: "\u7CBE\u7075\u4F7F\u7528\u7387\u3001\u9635\u5BB9\u80DC\u7387\u7B49\u7EDF\u8BA1",
  tools_ai_assistant: "AI \u52A9\u624B",
  tools_ai_assistant_desc: "\u81EA\u5E26 API Key\uFF0C\u57FA\u4E8E\u5E73\u53F0\u6570\u636E\u95EE\u7B54",
  ai_assistant_title: "\u901A\u7528 AI \u52A9\u624B",
  ai_config_toggle: "\u914D\u7F6E",
  ai_conversations_toggle: "\u4F1A\u8BDD",
  ai_not_configured_title: "\u5C1A\u672A\u914D\u7F6E\u6A21\u578B",
  ai_not_configured_desc: "\u8BF7\u5148\u9009\u62E9\u63A5\u53E3\u534F\u8BAE\u3001\u586B\u5199\u6A21\u578B\u540D\u4E0E API \u7AEF\u70B9\uFF0C\u5E76\u4FDD\u5B58\u4F60\u81EA\u5DF1\u7684 API Key\u3002Key \u4EC5\u4FDD\u5B58\u5728\u672C\u673A\u6D4F\u89C8\u5668\uFF0C\u4E0D\u4F1A\u4E0A\u4F20\u5230\u5E73\u53F0\u670D\u52A1\u5668\u3002",
  ai_not_configured_action: "\u53BB\u914D\u7F6E",
  ai_empty_title: "\u5F00\u59CB\u63D0\u95EE",
  ai_empty_desc: "\u4F8B\u5982\uFF1A\u672C\u5468\u7CBE\u7075\u4F7F\u7528\u7387\u5982\u4F55\uFF1F\u4EC0\u4E48\u5C5E\u6027\u514B\u5236\u706B\u961F\uFF1F",
  ai_error_dismiss: "\u5FFD\u7565",
  ai_input_placeholder: "\u8F93\u5165\u4F60\u7684\u95EE\u9898\u2026\uFF08Enter \u53D1\u9001\uFF0CShift+Enter \u6362\u884C\uFF09",
  ai_send: "\u53D1\u9001",
  ai_stop: "\u505C\u6B62",
  ai_style: "\u56DE\u7B54\u98CE\u683C",
  ai_style_fact: "\u4E8B\u5B9E",
  ai_style_advisor: "\u53C2\u8C0B",
  ai_char_count: "{{used}}/{{max}}",
  ai_conversations: "\u4F1A\u8BDD\u5386\u53F2",
  ai_new_conversation: "\u65B0\u4F1A\u8BDD",
  ai_conversations_empty: "\u6682\u65E0\u5386\u53F2\u4F1A\u8BDD",
  ai_conversation_untitled: "\u672A\u547D\u540D\u4F1A\u8BDD",
  ai_protocol: "\u63A5\u53E3\u534F\u8BAE",
  ai_protocol_hint: "\u670D\u52A1\u7AEF\u5C06\u81EA\u52A8\u8865\u5168\u8BF7\u6C42\u8DEF\u5F84\uFF1A{{path}}",
  ai_protocol_openai_chat: "OpenAI Chat Completions",
  ai_protocol_openai_responses: "OpenAI Responses",
  ai_protocol_anthropic: "Anthropic Messages",
  ai_model: "\u6A21\u578B\u540D",
  ai_model_hint: "\u6309\u4F9B\u5E94\u5546\u6587\u6863\u586B\u5199\uFF0C\u5982 gpt-4o-mini\u3001claude-3-5-sonnet",
  ai_model_placeholder: "\u8BF7\u8F93\u5165\u6A21\u578B\u540D",
  ai_endpoint: "API \u7AEF\u70B9",
  ai_endpoint_hint: "\u586B base URL \u5373\u53EF\uFF0C\u670D\u52A1\u7AEF\u4F1A\u81EA\u52A8\u8865\u5168 {{path}}",
  ai_endpoint_placeholder: "https://api.example.com",
  ai_history_limit: "\u5386\u53F2\u7A97\u53E3",
  ai_history_limit_hint: "\u968F\u8BF7\u6C42\u56DE\u5E26\u7684\u5386\u53F2\u6D88\u606F\u6761\u6570\uFF080 = \u4E0D\u5E26\u5386\u53F2\uFF09",
  ai_history_none: "\u4E0D\u5E26\u5386\u53F2",
  ai_key: "API Key",
  ai_key_placeholder: "\u7C98\u8D34\u4F60\u7684 API Key",
  ai_key_placeholder_saved: "\u5DF2\u4FDD\u5B58\uFF1B\u7C98\u8D34\u65B0 Key \u53EF\u8986\u76D6",
  ai_key_save: "\u4FDD\u5B58",
  ai_key_clear: "\u6E05\u9664",
  ai_key_saved: "\u5DF2\u4FDD\u5B58",
  ai_key_local_note: "Key \u4EC5\u4FDD\u5B58\u5728\u672C\u673A\u6D4F\u89C8\u5668\uFF0C\u4E0D\u4E0A\u4F20\u5E73\u53F0\u670D\u52A1\u5668",
  ai_connectivity_idle: "\u5C1A\u672A\u68C0\u6D4B\u8FDE\u63A5",
  ai_connectivity_testing: "\u6B63\u5728\u68C0\u6D4B\u8FDE\u63A5\u2026",
  ai_connectivity_retest: "\u91CD\u65B0\u68C0\u6D4B",
  ai_connectivity_ok: "\u8FDE\u63A5\u6B63\u5E38\uFF0C\u914D\u7F6E\u53EF\u7528",
  ai_connectivity_invalid_request: "\u914D\u7F6E\u4E0D\u5B8C\u6574\uFF0C\u8BF7\u586B\u5199\u6A21\u578B\u540D\u4E0E\u7AEF\u70B9",
  ai_connectivity_auth: "API Key \u65E0\u6548\u6216\u65E0\u6743\u9650\uFF0C\u8BF7\u68C0\u67E5\u540E\u91CD\u586B",
  ai_connectivity_not_found: "\u7AEF\u70B9\u6216\u6A21\u578B\u540D\u4E0D\u5B58\u5728\uFF0C\u8BF7\u68C0\u67E5\u914D\u7F6E",
  ai_connectivity_rate_limited: "\u89E6\u53D1\u4E86\u4E0A\u6E38\u9650\u6D41\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  ai_connectivity_bad_request: "\u4E0A\u6E38\u62D2\u7EDD\u4E86\u8BF7\u6C42\uFF0C\u8BF7\u68C0\u67E5\u6A21\u578B\u540D\u4E0E\u7AEF\u70B9",
  ai_connectivity_upstream: "\u4E0A\u6E38\u670D\u52A1\u5F02\u5E38\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  ai_connectivity_transport: "\u65E0\u6CD5\u8FDE\u63A5\u5230\u8BE5\u7AEF\u70B9\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u7AEF\u70B9\u5730\u5740",
  ai_connectivity_decode: "\u4E0A\u6E38\u8FD4\u56DE\u5185\u5BB9\u65E0\u6CD5\u89E3\u6790\uFF0C\u8BF7\u786E\u8BA4\u534F\u8BAE\u662F\u5426\u914D\u7F6E\u6B63\u786E",
  ai_connectivity_unauthorized: "\u767B\u5F55\u72B6\u6001\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u540E\u68C0\u6D4B",
  ai_connectivity_timeout: "\u68C0\u6D4B\u8D85\u65F6\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5",
  ai_connectivity_network: "\u7F51\u7EDC\u5F02\u5E38\uFF0C\u8BF7\u68C0\u67E5\u8FDE\u63A5\u540E\u91CD\u8BD5",
  ai_connectivity_server_unavailable: "\u5E73\u53F0\u670D\u52A1\u672A\u5C31\u7EEA\uFF08\u540E\u7AEF\u7248\u672C\u8FC7\u65E7\u6216\u5F02\u5E38\uFF09\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u8054\u7CFB\u7EF4\u62A4\u8005",
  ai_usage: "\u7528\u91CF\uFF1A\u8F93\u5165 {{input}} / \u8F93\u51FA {{output}} tokens",
  ai_caveat_window: "\u7EDF\u8BA1\u53E3\u5F84\uFF1A\u65F6\u95F4\u7A97\u4E3A\u6574\u5929\u53E3\u5F84\uFF08\u6309\u81EA\u7136\u65E5\u805A\u5408\uFF09",
  ai_caveat_stats: "\u7EDF\u8BA1\u53E3\u5F84\uFF1A\u4E0D\u542B\u65E0\u5FEB\u7167\u5BF9\u5C40",
  ai_error_privacy: "\u9700\u5148\u540C\u610F\u9690\u79C1\u653F\u7B56\u540E\u624D\u80FD\u4F7F\u7528",
  ai_error_bad_request: "\u8BF7\u6C42\u53C2\u6570\u4E0D\u5B8C\u6574\uFF0C\u8BF7\u68C0\u67E5\u6A21\u578B\u540D\u4E0E\u7AEF\u70B9",
  ai_error_too_long: "\u95EE\u9898\u8FC7\u957F\uFF0C\u8BF7\u7CBE\u7B80\u540E\u91CD\u8BD5",
  ai_error_moderation: "\u5185\u5BB9\u672A\u901A\u8FC7\u5B89\u5168\u5BA1\u6838",
  ai_error_not_found: "\u4F1A\u8BDD\u4E0D\u5B58\u5728\u6216\u4E0D\u5C5E\u4E8E\u5F53\u524D\u8D26\u53F7",
  ai_error_quota: "\u4ECA\u65E5\u989D\u5EA6\u5DF2\u7528\u5B8C\uFF0C\u8BF7\u660E\u65E5\u518D\u8BD5",
  ai_error_upstream: "\u6A21\u578B\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  ai_error_unauthorized: "\u767B\u5F55\u72B6\u6001\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55",
  ai_error_timeout: "\u8BF7\u6C42\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5",
  ai_error_network: "\u7F51\u7EDC\u5F02\u5E38\uFF0C\u8BF7\u68C0\u67E5\u8FDE\u63A5\u540E\u91CD\u8BD5",
  ai_error_stream: "\u56DE\u7B54\u751F\u6210\u4E2D\u65AD",
  ai_error_unknown: "\u53D1\u751F\u672A\u77E5\u9519\u8BEF\uFF0C\u8BF7\u91CD\u8BD5",
  tools_search_result_pets: "\u7CBE\u7075 {{count}}",
  tools_search_result_skills: "\u6280\u80FD {{count}}",
  tools_search_result_terms: "\u672F\u8BED {{count}}",
  tools_no_result: "\u6CA1\u6709\u627E\u5230\u5339\u914D\u7684\u7ED3\u679C",
  pet_list_title: "\u7CBE\u7075\u56FE\u9274",
  pet_list_empty: "\u7CBE\u7075\u5217\u8868\u4E3A\u7A7A",
  pet_list_no_match: "\u6CA1\u6709\u627E\u5230\u5339\u914D\u7684\u7CBE\u7075",
  pet_list_no_match_hint: "\u5C1D\u8BD5\u8C03\u6574\u641C\u7D22\u5173\u952E\u8BCD\uFF08\u652F\u6301\u7A7A\u683C\u5206\u9694\u591A\u8BCD\uFF09",
  pet_list_search_hint: "\u641C\u7D22\u7CBE\u7075\u540D\u79F0\u2026\uFF08\u591A\u8BCD\u7528\u9017\u53F7\u5206\u9694\uFF09",
  pet_list_temp_lineup: "\u4E34\u65F6\u9635\u5BB9",
  pet_list_already_added: "\u8BE5\u7CBE\u7075\u5DF2\u5728\u4E34\u65F6\u9635\u5BB9\u4E2D",
  pet_list_full: "\u4E34\u65F6\u9635\u5BB9\u5DF2\u6EE1",
  pet_list_enter_keyword: "\u8BF7\u8F93\u5165\u5173\u952E\u8BCD\u540E\u518D\u67E5\u8BE2",
  pet_list_filter_element: "\u5C5E\u6027",
  pet_list_filter_trait: "\u7279\u5F81",
  pet_list_sort: "\u6392\u5E8F",
  pet_list_all: "\u5168\u90E8",
  pet_list_load_error: "\u52A0\u8F7D\u5931\u8D25",
  pet_list_stat_base: "\u79CD\u65CF\u503C {{value}}",
  pet_list_stat_hp: "HP {{value}}",
  pet_list_stat_attack: "\u7269\u653B {{value}}",
  pet_list_stat_magic_attack: "\u9B54\u653B {{value}}",
  pet_list_stat_defense: "\u7269\u9632 {{value}}",
  pet_list_stat_magic_defense: "\u9B54\u9632 {{value}}",
  pet_list_stat_speed: "\u901F\u5EA6 {{value}}",
  pet_list_stat_effective: "\u6709\u6548 {{value}}",
  pet_list_stat_effective_attack: "\u6709\u6548\xB7\u7269\u653B {{value}}",
  pet_list_stat_effective_magic: "\u6709\u6548\xB7\u7279\u653B {{value}}",
  pet_list_stat_effective_defense: "\u6709\u6548\xB7\u7269\u9632 {{value}}",
  pet_list_stat_effective_magic_defense: "\u6709\u6548\xB7\u9B54\u9632 {{value}}",
  pet_list_filter_trait_label: "\u7279\u6027",
  pet_list_filter_skill_label: "\u6280\u80FD",
  skill_list_title: "\u6280\u80FD\u56FE\u9274",
  skill_list_empty: "\u65E0\u5339\u914D\u6280\u80FD",
  skill_list_empty_hint: "\u5C1D\u8BD5\u8C03\u6574\u641C\u7D22\u6761\u4EF6\u6216\u7B5B\u9009",
  skill_list_filter_element: "\u5C5E\u6027",
  skill_list_filter_category: "\u7C7B\u578B",
  skill_list_sort: "\u6392\u5E8F",
  skill_list_all: "\u5168\u90E8",
  skill_list_load_error: "\u52A0\u8F7D\u5931\u8D25",
  skill_list_cost: "\u80FD\u8017 {{cost}}",
  skill_list_power: "\u5A01\u529B {{power}}",
  skill_list_no_power: "\u65E0\u5A01\u529B",
  skill_list_priority: "\u5148\u624B",
  skill_category_physical: "\u7269\u7406",
  skill_category_magical: "\u9B54\u6CD5",
  skill_category_status: "\u53D8\u5316",
  skill_category_defense: "\u9632\u5FA1",
  skill_category_format: "{{category}}",
  multi_group_count_format: "{{count}}\u53EA",
  multi_group_header_format: "{{group}}\uFF08{{count}}\u53EA\uFF09",
  online_battle_title_matchmaking: "\u5728\u7EBF\u5339\u914D",
  online_battle_title_ready: "\u9996\u53D1\u786E\u8BA4",
  online_battle_title_ended: "\u5BF9\u5C40\u7ED3\u7B97",
  online_battle_title_error: "\u5BF9\u5C40\u9519\u8BEF",
  online_battle_title_default: "\u5728\u7EBF\u5BF9\u6218",
  online_battle_content_desc_back: "\u8FD4\u56DE",
  online_battle_loading_entering: "\u6B63\u5728\u8FDB\u5165\u5BF9\u6218\u2026",
  online_battle_loading_ai_fallback: "\u5339\u914D\u8D85\u65F6\uFF0C\u6B63\u5728\u8F6C\u5165\u672C\u5730 AI \u5BF9\u6218\u2026",
  online_battle_loading_lineup: "\u6B63\u5728\u52A0\u8F7D\u9635\u5BB9\u2026",
  online_battle_loading_battlefield: "\u6B63\u5728\u8FDB\u5165\u6218\u573A\u2026",
  online_battle_loading_settling: "\u6B63\u5728\u7ED3\u7B97\u2026",
  online_battle_error_default: "\u5BF9\u5C40\u53D1\u751F\u9519\u8BEF",
  online_battle_matchmaking_matching: "\u6B63\u5728\u5339\u914D\u5728\u7EBF\u73A9\u5BB6\u2026",
  online_battle_matchmaking_waited: "\u5DF2\u7B49\u5F85 {{seconds}} \u79D2",
  online_battle_matchmaking_cancel: "\u53D6\u6D88\u5339\u914D",
  online_battle_matchmaking_invite_sent: "\u5DF2\u5411\u5728\u7EBF\u73A9\u5BB6\u53D1\u9001\u5BF9\u6218\u9080\u8BF7",
  online_battle_ready_select_starter: "\u9009\u62E9\u9996\u53D1\u7CBE\u7075",
  online_battle_ready_both_confirmed: "\u53CC\u65B9\u5DF2\u786E\u8BA4\uFF0C\u6B63\u5728\u5F00\u6218\u2026",
  online_battle_ready_enemy_confirmed: "\u5BF9\u624B\u5DF2\u786E\u8BA4\u9996\u53D1\uFF0C\u8BF7\u786E\u8BA4\u2026",
  online_battle_ready_my_confirmed: "\u5DF2\u786E\u8BA4\u9996\u53D1\uFF0C\u7B49\u5F85\u5BF9\u624B\u2026",
  online_battle_ready_waiting: "\u7B49\u5F85\u53CC\u65B9\u786E\u8BA4\u9996\u53D1\uFF08{{seconds}} \u79D2\uFF09",
  online_battle_ready_confirmed: "\u5DF2\u786E\u8BA4",
  online_battle_ready_confirm_position: "\u786E\u8BA4\u9996\u53D1\uFF08{{position}}\u53F7\u4F4D\uFF09",
  online_battle_ready_enemy_team: "\u5BF9\u624B\u9635\u5BB9\uFF08\u9996\u53D1\u9884\u89C8\uFF09",
  online_battle_ready_pet_detail: "\u67E5\u770B\u8BE6\u60C5",
  online_battle_ready_nature: "\u6027\u683C\uFF1A{{nature}}",
  online_battle_reconnect_opponent_disconnected: "\u5BF9\u624B\u5DF2\u65AD\u5F00\u8FDE\u63A5\uFF0C\u5C06\u5728 {{seconds}} \u79D2\u5185\u91CD\u8FDE\uFF0C\u8D85\u65F6\u5224\u8D1F",
  online_battle_reconnect_self_disconnected: "\u8FDE\u63A5\u5DF2\u65AD\u5F00\uFF0C\u6B63\u5728\u91CD\u8FDE\u2026\uFF08{{seconds}} \u79D2\uFF09",
  online_battle_reconnect_now: "\u7ACB\u5373\u91CD\u8FDE",
  online_battle_action_cannot_act: "\u5F53\u524D\u7CBE\u7075\u65E0\u6CD5\u884C\u52A8",
  online_battle_action_no_skill: "\u65E0\u53EF\u7528\u6280\u80FD",
  online_battle_action_switch: "\u6362\u4EBA",
  online_battle_action_resonance: "\u5171\u9E23",
  online_battle_action_forfeit: "\u6295\u964D",
  online_battle_switch_force_title: "\u5F3A\u5236\u6362\u4EBA\uFF08{{pet}}\uFF09",
  online_battle_switch_faint: "\u9635\u4EA1",
  online_battle_team_status_fainted: "\u9635\u4EA1",
  online_battle_team_status_alive: "\u5B58\u6D3B {{alive}}/{{total}}",
  online_battle_switch_switch: "\u6362\u4EBA",
  online_battle_switch_no_available: "\u65E0\u53EF\u6362\u7CBE\u7075",
  online_battle_switch_select: "\u9009\u62E9\u6362\u5165\u7CBE\u7075",
  online_battle_evolution_title: "\u9009\u62E9\u8FDB\u5316\u65B9\u5411",
  online_battle_skill_choice_title: "\u9009\u62E9\u6280\u80FD\u5206\u652F",
  online_battle_skill_choice_light: "\u5149\u660E",
  online_battle_skill_choice_dark: "\u9ED1\u6697",
  online_battle_result_summary: "\u5171 {{turns}} \u56DE\u5408 \xB7 \u539F\u56E0\uFF1A{{reason}}",
  online_battle_ended_return: "\u8FD4\u56DE",
  online_battle_reason_forfeit: "\u5BF9\u65B9\u6295\u964D",
  online_battle_reason_max_turns: "\u8FBE\u5230\u56DE\u5408\u4E0A\u9650",
  online_battle_reason_lives_depleted: "\u751F\u547D\u8017\u5C3D",
  online_battle_reason_all_fainted: "\u5168\u90E8\u7CBE\u7075\u9635\u4EA1",
  online_battle_reason_opponent_timeout: "\u5BF9\u624B\u8D85\u65F6",
  online_battle_reason_cancelled: "\u5BF9\u5C40\u53D6\u6D88",
  login_title: "\u8D26\u53F7",
  login_tab_login: "\u767B\u5F55",
  login_tab_register: "\u6CE8\u518C",
  login_welcome_back: "\u6B22\u8FCE\u56DE\u6765",
  login_email_username_label: "\u90AE\u7BB1/\u7528\u6237\u540D",
  login_email_username_placeholder: "\u8F93\u5165\u6CE8\u518C\u90AE\u7BB1\u6216\u7528\u6237\u540D\uFF08\u8FC7\u6E21\u671F\u53CC\u901A\u9053\uFF09",
  login_password_label: "\u5BC6\u7801",
  login_forgot_password: "\u5FD8\u8BB0\u5BC6\u7801\uFF1F",
  login_remember_password: "\u8BB0\u4F4F\u5BC6\u7801",
  login_button: "\u767B\u5F55",
  login_go_register: "\u8FD8\u6CA1\u6709\u8D26\u53F7?\u53BB\u6CE8\u518C",
  register_heading: "\u521B\u5EFA\u8D26\u53F7",
  register_username_label: "\u7528\u6237\u540D",
  register_username_placeholder: "3-20 \u4F4D,\u5B57\u6BCD/\u6570\u5B57/\u4E0B\u5212\u7EBF/\u4E2D\u6587",
  register_password_label: "\u5BC6\u7801",
  register_password_placeholder: "\u81F3\u5C11 6 \u4F4D,\u542B\u5B57\u6BCD\u548C\u6570\u5B57",
  register_email_label: "\u90AE\u7BB1",
  register_email_placeholder: "\u8BF7\u8F93\u5165\u90AE\u7BB1\u5730\u5740\uFF08\u767B\u5F55\u51ED\u8BC1\uFF0C\u9700\u9A8C\u8BC1\uFF09",
  register_email_code_label: "\u90AE\u7BB1\u9A8C\u8BC1\u7801",
  register_email_code_placeholder: "6 \u4F4D\u6570\u5B57",
  register_email_required: "\u8BF7\u5148\u8F93\u5165\u90AE\u7BB1",
  register_code_sent: "\u9A8C\u8BC1\u7801\u5DF2\u53D1\u9001\u81F3\u90AE\u7BB1\uFF0C5 \u5206\u949F\u5185\u6709\u6548",
  register_get_code: "\u83B7\u53D6\u9A8C\u8BC1\u7801",
  register_consent_prefix: "\u6211\u5DF2\u9605\u8BFB\u5E76\u540C\u610F ",
  register_agreement: "\u300A\u7528\u6237\u534F\u8BAE\u300B",
  register_privacy_policy: "\u300A\u9690\u79C1\u653F\u7B56\u300B",
  register_err_username_length: "\u7528\u6237\u540D\u9700 3-20 \u4F4D",
  register_err_password_length: "\u5BC6\u7801\u81F3\u5C11 6 \u4F4D",
  register_err_email_required: "\u8BF7\u8F93\u5165\u90AE\u7BB1",
  register_err_agree_agreement: "\u8BF7\u5148\u52FE\u9009\u540C\u610F\u300A\u7528\u6237\u534F\u8BAE\u300B",
  register_err_agree_privacy: "\u8BF7\u5148\u52FE\u9009\u540C\u610F\u300A\u9690\u79C1\u653F\u7B56\u300B",
  register_err_code_length: "\u8BF7\u8F93\u5165 6 \u4F4D\u90AE\u7BB1\u9A8C\u8BC1\u7801",
  login_err_username_required: "\u8BF7\u8F93\u5165\u90AE\u7BB1\u6216\u7528\u6237\u540D",
  login_err_password_required: "\u8BF7\u8F93\u5165\u5BC6\u7801",
  login_err_email_taken: "\u8BE5\u90AE\u7BB1\u5DF2\u88AB\u6CE8\u518C\uFF0C\u8BF7\u76F4\u63A5\u767B\u5F55",
  login_err_rate_limited: "\u53D1\u9001\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7 60 \u79D2\u540E\u518D\u8BD5",
  login_err_daily_limit: "\u4ECA\u65E5\u53D1\u9001\u6B21\u6570\u5DF2\u8FBE\u4E0A\u9650\uFF0C\u8BF7\u660E\u5929\u518D\u8BD5",
  login_err_mail_send_failed: "\u90AE\u4EF6\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  login_err_invalid_email: "\u90AE\u7BB1\u683C\u5F0F\u4E0D\u6B63\u786E\u3002",
  login_err_operation_failed: "\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  register_err_username_required: "\u8BF7\u8F93\u5165\u7528\u6237\u540D",
  register_err_password_required: "\u8BF7\u8F93\u5165\u5BC6\u7801",
  register_button: "\u6CE8\u518C",
  register_go_login: "\u5DF2\u6709\u8D26\u53F7?\u53BB\u767B\u5F55",
  profile_title: "\u6211\u7684",
  profile_battle_history: "\u5BF9\u5C40\u8BB0\u5F55",
  profile_leaderboard: "\u6392\u884C\u699C",
  profile_win_rate: "\u80DC\u7387",
  profile_settings_section: "\u8BBE\u7F6E",
  profile_homepage: "\u4E2A\u4EBA\u4E3B\u9875",
  profile_homepage_desc: "\u67E5\u770B\u4E3B\u9875\u3001\u7CBE\u7075\u57F9\u517B\u3001\u9635\u5BB9\u5206\u4EAB",
  profile_email: "\u90AE\u7BB1",
  profile_email_unbound: "\u672A\u7ED1\u5B9A",
  profile_appearance: "\u5916\u89C2",
  profile_more_settings: "\u66F4\u591A\u8BBE\u7F6E",
  profile_more_settings_desc: "\u6218\u6597\u8BBE\u7F6E\u3001\u9690\u79C1\u8BBE\u7F6E",
  profile_logout: "\u9000\u51FA\u767B\u5F55",
  profile_logout_desc: "\u6E05\u9664\u5F53\u524D\u8D26\u53F7\u4F1A\u8BDD",
  profile_about_section: "\u5173\u4E8E",
  profile_about: "\u5173\u4E8E",
  profile_logout_confirm: "\u9000\u51FA\u767B\u5F55",
  profile_logout_confirm_text: "\u786E\u5B9A\u8981\u9000\u51FA\u5F53\u524D\u8D26\u53F7\u5417?\u9000\u51FA\u540E\u9700\u91CD\u65B0\u767B\u5F55\u624D\u80FD\u5728\u7EBF\u5339\u914D\u3002",
  profile_logout_action: "\u9000\u51FA",
  profile_validating: "\u4F1A\u8BDD\u6821\u9A8C\u4E2D\u2026",
  profile_click_login: "\u70B9\u51FB\u767B\u5F55",
  profile_login_desc: "\u767B\u5F55\u540E\u540C\u6B65\u9635\u5BB9\u3001\u5BF9\u6218\u8BB0\u5F55\u4E0E\u8BC4\u5206",
  profile_coins: "\u6D1B\u5955\u5E01\uFF1A{{coins}}",
  profile_coins_value: "\u6D1B\u5955\u5E01\uFF1A{{coins}}",
  profile_invite_desc: "\u9080\u8BF7\u597D\u53CB\u8D62\u6D1B\u5955\u5E01\u5956\u52B1",
  profile_login: "\u767B\u5F55",
  profile_analytics_desc: "\u6DF1\u5EA6\u5206\u6790\u3001\u64CD\u4F5C\u5EFA\u8BAE\u3001\u5BF9\u624B\u753B\u50CF",
  profile_appearance_title: "\u5916\u89C2\u8BBE\u7F6E",
  profile_theme_auto: "\u81EA\u52A8\u5207\u6362\u65E5\u95F4/\u591C\u95F4\u6A21\u5F0F",
  profile_theme_system: "\u8DDF\u968F\u7CFB\u7EDF",
  profile_theme_light: "\u65E5\u95F4\u6A21\u5F0F",
  profile_theme_dark: "\u591C\u95F4\u6A21\u5F0F",
  profile_ai_banner_title: "AI \u9AD8\u7EA7\u52A9\u624B \xB7 \u5373\u5C06\u63A8\u51FA",
  profile_ai_banner_toast: "AI \u9AD8\u7EA7\u529F\u80FD\u5373\u5C06\u63A8\u51FA\uFF0C\u656C\u8BF7\u671F\u5F85",
  profile_ai_banner_subtitle: "\u6DF1\u5EA6\u5206\u6790\u3001\u64CD\u4F5C\u5EFA\u8BAE\u3001\u5BF9\u624B\u753B\u50CF",
  profile_id_rating: "ID: {{id}}... \xB7 \u8BC4\u5206 {{rating}}",
  leaderboard_title: "\u6392\u884C\u699C",
  leaderboard_back: "\u8FD4\u56DE",
  leaderboard_load_failed: "\u52A0\u8F7D\u5931\u8D25",
  leaderboard_retry: "\u91CD\u8BD5",
  leaderboard_load_more_failed: "\u52A0\u8F7D\u66F4\u591A\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5",
  leaderboard_total_players: "\u5171{{num}}\u4EBA\u4E0A\u699C",
  leaderboard_ai_tag: "AI",
  leaderboard_not_generated: "\u6392\u884C\u699C\u5C1A\u672A\u751F\u6210",
  leaderboard_update_time: "\u6BCF\u65E5 4:00 \u66F4\u65B0",
  leaderboard_win_rate: "\u80DC\u7387",
  leaderboard_stats_total: "\u603B\u573A\u6B21",
  leaderboard_stats_wins: "\u80DC",
  leaderboard_stats_losses: "\u8D1F",
  leaderboard_my_rank: "\u6211\u7684\u6392\u540D",
  leaderboard_footer_format: "\u5171 {{count}} \u4EBA\u4E0A\u699C",
  leaderboard_anonymous: "\u533F\u540D",
  leaderboard_battle_stats_format: "{{count}} \u573A \xB7 \u80DC\u7387 {{rate}}",
  leaderboard_rating: "\u8BC4\u5206",
  leaderboard_me_tag: "\u6211",
  forgot_title: "\u5FD8\u8BB0\u5BC6\u7801",
  forgot_reset_success: "\u5BC6\u7801\u91CD\u7F6E\u6210\u529F",
  forgot_email_label: "\u90AE\u7BB1",
  forgot_email_placeholder: "\u8BF7\u8F93\u5165\u7ED1\u5B9A\u8D26\u53F7\u7684\u90AE\u7BB1",
  forgot_code_label: "\u9A8C\u8BC1\u7801",
  forgot_code_placeholder: "6 \u4F4D\u6570\u5B57\u9A8C\u8BC1\u7801",
  forgot_send_code: "\u83B7\u53D6\u9A8C\u8BC1\u7801",
  forgot_new_password_label: "\u65B0\u5BC6\u7801",
  forgot_new_password_placeholder: "\u81F3\u5C11 6 \u4F4D\uFF0C\u542B\u5B57\u6BCD\u548C\u6570\u5B57",
  forgot_confirm_password_label: "\u786E\u8BA4\u65B0\u5BC6\u7801",
  forgot_confirm_password_placeholder: "\u518D\u6B21\u8F93\u5165\u65B0\u5BC6\u7801",
  forgot_hide_password: "\u9690\u85CF\u5BC6\u7801",
  forgot_show_password: "\u663E\u793A\u5BC6\u7801",
  forgot_reset_button: "\u91CD\u7F6E\u5BC6\u7801",
  forgot_intro_title: "\u901A\u8FC7\u90AE\u7BB1\u91CD\u7F6E\u5BC6\u7801",
  forgot_intro_body: "\u9A8C\u8BC1\u7801\u5C06\u53D1\u9001\u81F3\u60A8\u7ED1\u5B9A\u7684\u90AE\u7BB1\uFF0C5 \u5206\u949F\u5185\u6709\u6548\u3002\u82E5\u90AE\u7BB1\u672A\u7ED1\u5B9A\u6216\u672A\u9A8C\u8BC1\uFF0C\u5C06\u65E0\u6CD5\u6536\u5230\u9A8C\u8BC1\u7801\u3002",
  forgot_err_fields_required: "\u8BF7\u586B\u5199\u90AE\u7BB1\u3001\u9A8C\u8BC1\u7801\u4E0E\u65B0\u5BC6\u7801",
  forgot_err_password_mismatch: "\u4E24\u6B21\u8F93\u5165\u7684\u65B0\u5BC6\u7801\u4E0D\u4E00\u81F4",
  forgot_err_code_invalid: "\u9A8C\u8BC1\u7801\u65E0\u6548\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u83B7\u53D6",
  forgot_err_reset_failed: "\u5BC6\u7801\u91CD\u7F6E\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  email_bind_title_bind: "\u7ED1\u5B9A\u90AE\u7BB1",
  email_bind_title_change: "\u6362\u7ED1\u90AE\u7BB1",
  email_bind_email_label: "\u90AE\u7BB1",
  email_bind_new_email_label: "\u65B0\u90AE\u7BB1",
  email_bind_email_placeholder: "\u8BF7\u8F93\u5165\u90AE\u7BB1\u5730\u5740",
  email_bind_current_password_label: "\u5F53\u524D\u5BC6\u7801",
  email_bind_current_password_placeholder: "\u6362\u7ED1\u9700\u9A8C\u8BC1\u5F53\u524D\u5BC6\u7801",
  email_bind_code_label: "\u9A8C\u8BC1\u7801",
  email_bind_code_placeholder: "6 \u4F4D\u6570\u5B57\u9A8C\u8BC1\u7801",
  email_bind_send_code: "\u83B7\u53D6\u9A8C\u8BC1\u7801",
  email_bind_confirm_bind: "\u786E\u8BA4\u7ED1\u5B9A",
  email_bind_confirm_change: "\u786E\u8BA4\u6362\u7ED1",
  email_bind_intro_body_bind: "\u7ED1\u5B9A\u90AE\u7BB1\u540E\u53EF\u7528\u4E8E\u8D26\u53F7\u767B\u5F55\u3001\u627E\u56DE\u5BC6\u7801\uFF0C\u4EE5\u53CA\u63A5\u6536\u91CD\u8981\u901A\u77E5\u3002\u9A8C\u8BC1\u7801\u5C06\u901A\u8FC7\u90AE\u4EF6\u53D1\u9001\uFF0C5 \u5206\u949F\u5185\u6709\u6548\u3002",
  email_bind_intro_body_change: "\u66F4\u6362\u7ED1\u5B9A\u90AE\u7BB1\u540E\uFF0C\u539F\u90AE\u7BB1\u5C06\u7ACB\u5373\u5931\u6548\u3002\u9A8C\u8BC1\u7801 5 \u5206\u949F\u5185\u6709\u6548\u3002",
  email_bind_current_email_label: "\u5F53\u524D\u90AE\u7BB1",
  email_bind_not_set: "\u672A\u8BBE\u7F6E",
  email_bind_change: "\u66F4\u6362",
  battle_assistant_title: "\u6218\u6597\u52A9\u624B",
  battle_assistant_reset: "\u91CD\u7F6E",
  battle_assistant_step1_title: "\u6211\u65B9\u9635\u5BB9\u9009\u62E9",
  battle_assistant_step2_title: "\u654C\u65B9\u7CBE\u7075\u9009\u62E9",
  battle_assistant_step3_title: "\u9996\u53D1\u9009\u62E9",
  battle_assistant_start_analyze: "\u5F00\u59CB\u5206\u6790",
  battle_assistant_start_analyze_disabled: "\u53CC\u65B9\u9635\u5BB9\u5404\u6EE1 6 \u53EA\u540E\u5206\u6790",
  battle_assistant_enemy_inference_title: "\u654C\u65B9\u6027\u683C IV \u63A8\u65AD",
  battle_assistant_my_starter: "\u6211\u65B9\u9996\u53D1",
  battle_assistant_enemy_starter: "\u654C\u65B9\u9996\u53D1",
  battle_assistant_start_battle: "\u5F00\u59CB\u5BF9\u5C40",
  battle_assistant_starter_hint: "\u70B9\u51FB\u53CC\u65B9\u7CBE\u7075\u5934\u50CF\u9009\u62E9\u9996\u53D1\uFF0C\u53CC\u65B9\u90FD\u9009\u5B9A\u540E\u53EF\u5F00\u59CB\u5BF9\u5C40",
  battle_assistant_select_team_first: "\u8BF7\u5148\u9009\u62E9\u6211\u65B9\u961F\u4F0D",
  battle_assistant_local_simulation: "\u672C\u5730\u63A8\u6F14\uFF08\u5DE6\u53F3\u4E92\u640F\uFF09",
  battle_assistant_floating_started: "\u60AC\u6D6E\u5BF9\u6218\u5DF2\u542F\u52A8\uFF0C\u5207\u6362\u5230\u6E38\u620F\u5F00\u59CB\u5BF9\u5C40",
  battle_assistant_overlay_permission_title: "\u9700\u8981\u60AC\u6D6E\u7A97\u6743\u9650",
  battle_assistant_overlay_permission_desc: "\u300C\u5F00\u59CB\u5BF9\u5C40\u300D\u9700\u8981\u300C\u663E\u793A\u5728\u5176\u4ED6\u5E94\u7528\u4E0A\u5C42\u300D\u6743\u9650\u4EE5\u663E\u793A\u60AC\u6D6E\u5BF9\u6218\u52A9\u624B\uFF0C\u8BF7\u5728\u7CFB\u7EDF\u8BBE\u7F6E\u4E2D\u5F00\u542F\u3002",
  battle_assistant_go_authorize: "\u53BB\u6388\u6743",
  battle_assistant_speed_line_compare: "\u901F\u5EA6\u7EBF\u5BF9\u6BD4",
  battle_assistant_speed_line: "\u901F\u5EA6\u7EBF",
  battle_assistant_speed_legend_me: "\u6211\u65B9\uFF08\u786E\u5B9A\u503C\uFF09",
  battle_assistant_speed_legend_enemy: "\u654C\u65B9\uFF08\u901F\u5EA6\u8303\u56F4\uFF09",
  battle_assistant_speed_fastest_format: "\u6211\u65B9\u6700\u5FEB: {{name}}\uFF08{{value}}\uFF09",
  battle_assistant_speed_enemy_count_format: "\xB7 \u654C\u65B9 {{count}} \u53EA",
  battle_assistant_click_to_view: "\u70B9\u51FB\u67E5\u770B",
  battle_assistant_speed_value_format: "\u901F\u5EA6 {{value}}",
  battle_assistant_iv_range_format: "\u901F\u5EA6\u4E2A\u4F53: {{range}}",
  battle_assistant_lead_suggestion: "\u9996\u53D1\u5EFA\u8BAE",
  battle_assistant_click_select_team: "\u70B9\u51FB\u9009\u62E9\u6211\u65B9\u9635\u5BB9",
  battle_assistant_unnamed_team: "\u672A\u547D\u540D\u961F\u4F0D",
  battle_assistant_team_pet_count_format: "{{count}} \u53EA\u7CBE\u7075 \xB7 \u70B9\u51FB\u5207\u6362",
  battle_assistant_select_team: "\u9009\u62E9\u6211\u65B9\u9635\u5BB9",
  battle_assistant_team_picker_count_full: "{{count}} \u53EA\u7CBE\u7075",
  battle_assistant_team_picker_count_incomplete: "{{count}} \u53EA\u7CBE\u7075\uFF08\u9635\u5BB9\u4E0D\u8DB36\u53EA\uFF09",
  battle_assistant_remove: "\u79FB\u9664",
  battle_assistant_select: "\u9009",
  battle_assistant_locked: "\u9501\u5B9A",
  battle_assistant_close: "\u5173\u95ED",
  legal_service_title: "\u8F6F\u4EF6\u8BB8\u53EF\u53CA\u670D\u52A1\u534F\u8BAE",
  legal_privacy_guide_title: "\u9690\u79C1\u4FDD\u62A4\u6307\u5F15",
  legal_default_user_agreement_title: "\u7528\u6237\u534F\u8BAE",
  legal_default_privacy_policy_title: "\u9690\u79C1\u653F\u7B56",
  legal_user_agreement_title_1: "\u4E00\u3001\u534F\u8BAE\u7684\u63A5\u53D7",
  legal_user_agreement_title_2: "\u4E8C\u3001\u670D\u52A1\u8BF4\u660E",
  legal_user_agreement_title_3: "\u4E09\u3001\u8D26\u53F7\u6CE8\u518C\u4E0E\u4F7F\u7528",
  legal_user_agreement_title_4: "\u56DB\u3001\u77E5\u8BC6\u4EA7\u6743\u4E0E\u7248\u6743\u58F0\u660E\uFF08\u91CD\u8981\uFF09",
  legal_user_agreement_title_5: "\u4E94\u3001\u514D\u8D23\u58F0\u660E",
  legal_user_agreement_title_6: "\u516D\u3001\u7528\u6237\u884C\u4E3A\u89C4\u8303",
  legal_user_agreement_title_7: "\u4E03\u3001\u670D\u52A1\u7684\u53D8\u66F4\u4E0E\u7EC8\u6B62",
  legal_user_agreement_title_8: "\u516B\u3001\u9690\u79C1\u653F\u7B56\u7684\u5F15\u7528",
  legal_user_agreement_title_9: "\u4E5D\u3001\u4E89\u8BAE\u89E3\u51B3\u4E0E\u9002\u7528\u6CD5\u5F8B",
  legal_user_agreement_title_10: "\u5341\u3001\u8054\u7CFB\u6211\u4EEC",
  legal_user_agreement_body_1: '\u6B22\u8FCE\u4F7F\u7528 Loy Showdown\uFF08\u4EE5\u4E0B\u7B80\u79F0"\u672C\u670D\u52A1"\uFF09\u3002\u5728\u4F7F\u7528\u672C\u670D\u52A1\u524D\uFF0C\u8BF7\u60A8\u4ED4\u7EC6\u9605\u8BFB\u5E76\u5145\u5206\u7406\u89E3\u672C\u534F\u8BAE\u53CA\u300A\u9690\u79C1\u653F\u7B56\u300B\u3002\u60A8\u70B9\u51FB"\u540C\u610F"\u6216\u5B9E\u9645\u4F7F\u7528\u672C\u670D\u52A1\uFF0C\u5373\u8868\u793A\u60A8\u5DF2\u9605\u8BFB\u3001\u7406\u89E3\u5E76\u540C\u610F\u63A5\u53D7\u672C\u534F\u8BAE\u5168\u90E8\u6761\u6B3E\u3002\u82E5\u60A8\u4E0D\u540C\u610F\u672C\u534F\u8BAE\u4EFB\u4F55\u6761\u6B3E\uFF0C\u8BF7\u52FF\u4F7F\u7528\u672C\u670D\u52A1\u3002',
  legal_user_agreement_body_2: "1. \u672C\u670D\u52A1\u662F\u4E00\u6B3E\u9762\u5411\u300A\u6D1B\u514B\u738B\u56FD\u300B\u73A9\u5BB6\u7684\u975E\u5B98\u65B9\u5BF9\u6218\u8F85\u52A9\u4E0E\u6570\u636E\u5DE5\u5177\uFF0C\u63D0\u4F9B\u9635\u5BB9\u7BA1\u7406\u3001\u6218\u6597\u8BB0\u5F55\u3001AI \u987E\u95EE\u3001\u5BA0\u7269\u56FE\u9274\u7B49\u529F\u80FD\u3002\n2. \u672C\u670D\u52A1\u4E0D\u96B6\u5C5E\u4E8E\u817E\u8BAF\u516C\u53F8\uFF0C\u4E0E\u300A\u6D1B\u514B\u738B\u56FD\u300B\u5B98\u65B9\u65E0\u4EFB\u4F55\u96B6\u5C5E\u6216\u5408\u4F5C\u5173\u7CFB\u3002\n3. \u672C\u670D\u52A1\u901A\u8FC7\u7528\u6237\u672C\u5730\u8BC6\u522B\u4E0E\u81EA\u6709\u6570\u636E\u63A5\u53E3\u63D0\u4F9B\u529F\u80FD\uFF0C\u4E0D\u4FDD\u8BC1\u4E0E\u5B98\u65B9\u6E38\u620F\u7248\u672C\u7684\u5B9E\u65F6\u4E00\u81F4\u6027\u3002",
  legal_user_agreement_body_3: "1. \u60A8\u9700\u5BF9\u8D26\u53F7\u4E0B\u7684\u6240\u6709\u6D3B\u52A8\u8D1F\u8D23\uFF0C\u59A5\u5584\u4FDD\u7BA1\u767B\u5F55\u51ED\u636E\u3002\n2. \u60A8\u627F\u8BFA\u63D0\u4F9B\u771F\u5B9E\u3001\u51C6\u786E\u7684\u6CE8\u518C\u4FE1\u606F\uFF0C\u5E76\u5BF9\u4FE1\u606F\u771F\u5B9E\u6027\u8D1F\u8D23\u3002\n3. \u6211\u4EEC\u4FDD\u7559\u5728\u60A8\u8FDD\u53CD\u672C\u534F\u8BAE\u6216\u76F8\u5173\u6CD5\u5F8B\u6CD5\u89C4\u65F6\uFF0C\u6682\u505C\u6216\u7EC8\u6B62\u60A8\u8D26\u53F7\u53CA\u670D\u52A1\u7684\u6743\u5229\u3002\n4. \u8D26\u53F7\u6240\u6709\u6743\u5F52\u8FD0\u8425\u65B9\uFF0C\u60A8\u4EC5\u4EAB\u6709\u4F7F\u7528\u6743\u3002",
  legal_user_agreement_body_4: "1. \u6E38\u620F\u6570\u636E\u4E0E\u8D44\u6E90\u6743\u5C5E\uFF1A\u672C\u670D\u52A1\u6240\u6D89\u53CA\u7684\u300A\u6D1B\u514B\u738B\u56FD\u300B\u76F8\u5173\u6E38\u620F\u6570\u636E\u3001\u540D\u79F0\u3001\u5F62\u8C61\u3001\u7F8E\u672F\u8D44\u6E90\u3001\u6280\u80FD/\u7279\u6027\u63CF\u8FF0\u7B49\u5185\u5BB9\u7684\u7248\u6743\u53CA\u76F8\u5173\u6743\u5229\u5747\u5F52\u817E\u8BAF\u516C\u53F8\u6240\u6709\u3002\u672C\u670D\u52A1\u5BF9\u4E0A\u8FF0\u5185\u5BB9\u7684\u4F7F\u7528\u4EC5\u9650\u4E8E\u4E3A\u73A9\u5BB6\u63D0\u4F9B\u975E\u5546\u4E1A\u6027\u7684\u4E2A\u4EBA\u8F85\u52A9\u53C2\u8003\u3002\n2. \u672C\u670D\u52A1\u81EA\u6709\u5185\u5BB9\uFF1A\u9664\u524D\u8FF0\u7B2C\u4E09\u65B9\u5185\u5BB9\u5916\uFF0C\u672C\u670D\u52A1\u672C\u8EAB\u7684\u8F6F\u4EF6\u3001\u754C\u9762\u8BBE\u8BA1\u3001\u539F\u521B\u7B97\u6CD5\u4E0E\u6587\u6863\u7531\u8FD0\u8425\u65B9\u4EAB\u6709\u76F8\u5E94\u6743\u5229\u3002\n3. \u4F7F\u7528\u9650\u5236\uFF1A\u672A\u7ECF\u817E\u8BAF\u516C\u53F8\u4E66\u9762\u8BB8\u53EF\uFF0C\u60A8\u4E0D\u5F97\u5C06\u672C\u670D\u52A1\u4E2D\u7684\u6E38\u620F\u76F8\u5173\u6570\u636E\u7528\u4E8E\u5546\u4E1A\u7528\u9014\u3001\u518D\u5206\u53D1\u6216\u725F\u5229\u3002\n4. \u5982\u6743\u5229\u65B9\u8BA4\u4E3A\u672C\u670D\u52A1\u5B58\u5728\u4FB5\u6743\u5185\u5BB9\uFF0C\u53EF\u901A\u8FC7\u672C\u534F\u8BAE\u4E0B\u65B9\u8054\u7CFB\u65B9\u5F0F\u901A\u77E5\u6211\u4EEC\uFF0C\u6211\u4EEC\u5C06\u53CA\u65F6\u5904\u7406\u3002",
  legal_user_agreement_body_5: "1. \u975E\u5B98\u65B9\u6027\u8D28\uFF1A\u672C\u670D\u52A1\u4E3A\u7B2C\u4E09\u65B9\u975E\u5B98\u65B9\u5DE5\u5177\uFF0C\u5176\u63D0\u4F9B\u7684\u6570\u636E\u3001\u5EFA\u8BAE\u3001AI \u5206\u6790\u7ED3\u679C\u4EC5\u4F9B\u53C2\u8003\uFF0C\u4E0D\u6784\u6210\u4EFB\u4F55\u5B98\u65B9\u6307\u5F15\uFF1B\u56E0\u4F7F\u7528\u672C\u670D\u52A1\u4EA7\u751F\u7684\u4EFB\u4F55\u76F4\u63A5\u6216\u95F4\u63A5\u635F\u5931\uFF0C\u8FD0\u8425\u65B9\u4E0D\u627F\u62C5\u8D23\u4EFB\u3002\n2. \u6570\u636E\u51C6\u786E\u6027\uFF1A\u6211\u4EEC\u5C3D\u529B\u4FDD\u8BC1\u6570\u636E\u51C6\u786E\uFF0C\u4F46\u4E0D\u5BF9\u6570\u636E\u8BEF\u5DEE\u3001\u5EF6\u8FDF\u6216\u9057\u6F0F\u627F\u62C5\u8D23\u4EFB\u3002\n3. \u60AC\u6D6E\u7A97\u4E0E\u5C4F\u5E55\u6355\u83B7\uFF1A\u672C\u670D\u52A1\u7684\u60AC\u6D6E\u7A97\u4E0E\u5C4F\u5E55\u6355\u83B7\u529F\u80FD\u4EC5\u5728\u672C\u5730\u5904\u7406\uFF0C\u4E0D\u4F1A\u4E0A\u4F20\u60A8\u7684\u6E38\u620F\u753B\u9762\uFF1B\u4F46\u56E0\u7CFB\u7EDF\u517C\u5BB9\u3001\u6743\u9650\u53D8\u66F4\u7B49\u5BFC\u81F4\u7684\u529F\u80FD\u5F02\u5E38\uFF0C\u8FD0\u8425\u65B9\u4E0D\u627F\u62C5\u8D23\u4EFB\u3002\n4. \u7B2C\u4E09\u65B9\u670D\u52A1\uFF1A\u6837\u672C\u8D21\u732E\u7B49\u53EF\u9009\u529F\u80FD\u6D89\u53CA\u7B2C\u4E09\u65B9\u5B58\u50A8\uFF08Cloudflare\uFF09\uFF0C\u5176\u670D\u52A1\u53EF\u7528\u6027\u53D7\u7B2C\u4E09\u65B9\u7EA6\u675F\u3002\n5. \u4E0D\u53EF\u6297\u529B\uFF1A\u56E0\u7F51\u7EDC\u6545\u969C\u3001\u9ED1\u5BA2\u653B\u51FB\u3001\u81EA\u7136\u707E\u5BB3\u7B49\u4E0D\u53EF\u6297\u529B\u5BFC\u81F4\u670D\u52A1\u4E2D\u65AD\u6216\u6570\u636E\u635F\u5931\uFF0C\u8FD0\u8425\u65B9\u4E0D\u627F\u62C5\u8D23\u4EFB\u3002",
  legal_user_agreement_body_6: "\u60A8\u4E0D\u5F97\u5229\u7528\u672C\u670D\u52A1\uFF1A\n1. \u8FDD\u53CD\u4EFB\u4F55\u6CD5\u5F8B\u6CD5\u89C4\u6216\u516C\u5E8F\u826F\u4FD7\uFF1B\n2. \u5E72\u6270\u3001\u7834\u574F\u672C\u670D\u52A1\u6B63\u5E38\u8FD0\u884C\u6216\u7F51\u7EDC\u5B89\u5168\uFF1B\n3. \u9006\u5411\u5DE5\u7A0B\u3001\u7834\u89E3\u6216\u672A\u7ECF\u6388\u6743\u5730\u6293\u53D6\u672C\u670D\u52A1\u6570\u636E\uFF1B\n4. \u5229\u7528\u672C\u670D\u52A1\u4ECE\u4E8B\u4EFB\u4F55\u5546\u4E1A\u725F\u5229\u6216\u4E0D\u6B63\u5F53\u7ADE\u4E89\uFF1B\n5. \u4FB5\u72AF\u4EFB\u4F55\u7B2C\u4E09\u65B9\u7684\u77E5\u8BC6\u4EA7\u6743\u6216\u5176\u4ED6\u5408\u6CD5\u6743\u76CA\u3002\n\u8FDD\u53CD\u4E0A\u8FF0\u89C4\u8303\u7684\uFF0C\u6211\u4EEC\u6709\u6743\u7ACB\u5373\u7EC8\u6B62\u670D\u52A1\u5E76\u4FDD\u7559\u8FFD\u7A76\u6CD5\u5F8B\u8D23\u4EFB\u7684\u6743\u5229\u3002",
  legal_user_agreement_body_7: "1. \u6211\u4EEC\u53EF\u80FD\u56E0\u4E1A\u52A1\u8C03\u6574\u3001\u6280\u672F\u5347\u7EA7\u7B49\u539F\u56E0\u53D8\u66F4\u3001\u6682\u505C\u6216\u7EC8\u6B62\u90E8\u5206\u6216\u5168\u90E8\u670D\u52A1\uFF0C\u5E76\u5C3D\u5408\u7406\u52AA\u529B\u63D0\u524D\u901A\u77E5\u3002\n2. \u60A8\u53EF\u968F\u65F6\u505C\u6B62\u4F7F\u7528\u5E76\u6CE8\u9500\u8D26\u53F7\u3002",
  legal_user_agreement_body_8: "\u672C\u670D\u52A1\u7684\u4E2A\u4EBA\u4FE1\u606F\u5904\u7406\u89C4\u5219\u4EE5\u300A\u9690\u79C1\u653F\u7B56\u300B\u4E3A\u51C6\uFF0C\u540E\u8005\u4E3A\u672C\u534F\u8BAE\u4E0D\u53EF\u5206\u5272\u7684\u7EC4\u6210\u90E8\u5206\u3002",
  legal_user_agreement_body_9: "1. \u672C\u534F\u8BAE\u7684\u8BA2\u7ACB\u3001\u6267\u884C\u548C\u89E3\u91CA\u53CA\u4E89\u8BAE\u7684\u89E3\u51B3\u5747\u9002\u7528\u4E2D\u534E\u4EBA\u6C11\u5171\u548C\u56FD\u5927\u9646\u5730\u533A\u6CD5\u5F8B\u3002\n2. \u56E0\u672C\u534F\u8BAE\u5F15\u8D77\u7684\u6216\u4E0E\u672C\u534F\u8BAE\u6709\u5173\u7684\u4EFB\u4F55\u4E89\u8BAE\uFF0C\u53CC\u65B9\u5E94\u53CB\u597D\u534F\u5546\u89E3\u51B3\uFF1B\u534F\u5546\u4E0D\u6210\u7684\uFF0C\u4EFB\u4F55\u4E00\u65B9\u5747\u53EF\u5411\u8FD0\u8425\u65B9\u6240\u5728\u5730\u6709\u7BA1\u8F96\u6743\u7684\u4EBA\u6C11\u6CD5\u9662\u63D0\u8D77\u8BC9\u8BBC\u3002",
  legal_user_agreement_body_10: '\u90AE\u7BB1\uFF1A[\u8FD0\u8425\u8054\u7CFB\u90AE\u7BB1]\u3002\n\u5982\u6D89\u53CA\u77E5\u8BC6\u4EA7\u6743\u4FB5\u6743\u901A\u77E5\uFF0C\u8BF7\u4E8E\u90AE\u4EF6\u6807\u9898\u6CE8\u660E"\u4FB5\u6743\u901A\u77E5"\u5E76\u63D0\u4F9B\u6743\u5C5E\u8BC1\u660E\u3002\n\n\u672C\u534F\u8BAE\u4E0E\u300A\u9690\u79C1\u653F\u7B56\u300B\u5171\u540C\u6784\u6210\u60A8\u4F7F\u7528\u672C\u670D\u52A1\u7684\u5B8C\u6574\u7EA6\u5B9A\u3002',
  legal_privacy_policy_title_1: "\u4E00\u3001\u6211\u4EEC\u662F\u8C01",
  legal_privacy_policy_title_2_1: "\u4E8C\uFF08\u4E00\uFF09\u8D26\u53F7\u4E0E\u767B\u5F55\u4FE1\u606F\uFF08\u4E1A\u52A1\u5FC5\u9700\uFF0C\u4F7F\u7528\u5373\u540C\u610F\uFF09",
  legal_privacy_policy_title_2_2: "\u4E8C\uFF08\u4E8C\uFF09\u8BB0\u4F4F\u5BC6\u7801\u51ED\u636E\uFF08\u57FA\u4E8E\u540C\u610F\uFF0C\u53EF\u64A4\u56DE\uFF09",
  legal_privacy_policy_title_2_3: "\u4E8C\uFF08\u4E09\uFF09\u7528\u6237\u53CD\u9988\uFF08\u57FA\u4E8E\u540C\u610F\uFF0C\u53EF\u64A4\u56DE\uFF09",
  legal_privacy_policy_title_2_4: "\u4E8C\uFF08\u56DB\uFF09\u5C4F\u5E55\u6355\u83B7\u4E0E\u672C\u5730\u8BC6\u522B\uFF08\u672C\u5730\u5904\u7406\uFF0C\u4E0D\u4E0A\u4F20\uFF09",
  legal_privacy_policy_title_2_5: "\u4E8C\uFF08\u4E94\uFF09\u5BF9\u5C40\u7EDF\u8BA1\u4E0E\u9010\u56DE\u5408\u6570\u636E\uFF08\u5408\u540C\u5FC5\u9700\uFF1B\u4E0A\u4F20\u968F\u300A\u9690\u79C1\u653F\u7B56\u300B\u540C\u610F\u72B6\u6001\u63A7\u5236\uFF09",
  legal_privacy_policy_title_2_6: "\u4E8C\uFF08\u516D\uFF09\u9519\u8BEF\u4E0E\u5D29\u6E83\u6570\u636E\uFF08\u533F\u540D\u6279\u91CF\u4E0A\u62A5\uFF09",
  legal_privacy_policy_title_2_7: "\u4E8C\uFF08\u4E03\uFF09\u53EF\u9009\u529F\u80FD\uFF1A\u6837\u672C\u8D21\u732E\uFF08\u9ED8\u8BA4\u5173\u95ED\uFF0C\u9700\u5355\u72EC\u6388\u6743\uFF09",
  legal_privacy_policy_title_2_8: "\u4E8C\uFF08\u516B\uFF09\u53EF\u9009\u529F\u80FD\uFF1A\u63A8\u9001\u6807\u8BC6\uFF08\u7EDF\u4E00\u6837\u672C\uFF0C\u9ED8\u8BA4\u5173\u95ED\uFF0C\u9700\u5355\u72EC\u6388\u6743\uFF09",
  legal_privacy_policy_title_3: "\u4E09\u3001\u6743\u9650\u8BF4\u660E",
  legal_privacy_policy_title_4: "\u56DB\u3001\u6570\u636E\u7684\u5B58\u50A8\u4E0E\u5171\u4EAB",
  legal_privacy_policy_title_5: "\u4E94\u3001\u60A8\u7684\u6743\u5229\uFF08PIPL \u7B2C 44\u201347 \u6761\uFF09",
  legal_privacy_policy_title_6: "\u516D\u3001\u672A\u6210\u5E74\u4EBA\u4FDD\u62A4",
  legal_privacy_policy_title_7: "\u4E03\u3001\u653F\u7B56\u7684\u53D8\u66F4",
  legal_privacy_policy_title_8: "\u516B\u3001\u8054\u7CFB\u6211\u4EEC",
  legal_privacy_policy_body_1: '\u672C\u9690\u79C1\u653F\u7B56\u9002\u7528\u4E8E Loy Showdown\uFF08\u4EE5\u4E0B\u7B80\u79F0"\u672C\u5E94\u7528"\uFF09Android \u5BA2\u6237\u7AEF\u3002\n\u8FD0\u8425\u4E3B\u4F53\uFF1A[\u8FD0\u8425\u4E3B\u4F53\u540D\u79F0]\uFF1B\u8054\u7CFB\u90AE\u7BB1\uFF1A[\u9690\u79C1\u8054\u7CFB\u90AE\u7BB1]\u3002\n\u82E5\u60A8\u5BF9\u672C\u653F\u7B56\u6709\u4EFB\u4F55\u7591\u95EE\uFF0C\u53EF\u901A\u8FC7\u4E0A\u8FF0\u90AE\u7BB1\u8054\u7CFB\u6211\u4EEC\u3002',
  legal_privacy_policy_body_2_1: '\u4E3A\u63D0\u4F9B\u8D26\u53F7\u767B\u5F55\u3001\u4E91\u7AEF\u9635\u5BB9\u540C\u6B65\u7B49\u670D\u52A1\uFF0C\u6211\u4EEC\u6536\u96C6\u5E76\u5904\u7406\uFF1A\u7528\u6237\u540D\u3001\u5BC6\u7801\u3001\u90AE\u7BB1\u3001\u6635\u79F0\uFF08\u6CE8\u518C/\u767B\u5F55/\u90AE\u7BB1\u7ED1\u5B9A/\u5BC6\u7801\u91CD\u7F6E\uFF0C\u52A0\u5BC6\u4F20\u8F93\u81F3\u81EA\u6709\u670D\u52A1\u5668\uFF0C\u5BC6\u7801\u672C\u5730\u4EE5 AES-256-GCM \u52A0\u5BC6\u5B58\u50A8\uFF09\u3001\u8BBE\u5907\u5E73\u53F0\u6807\u8BC6\uFF08\u8D26\u53F7\u4E0E\u8BBE\u5907\u7ED1\u5B9A\u3001\u591A\u7AEF\u4F1A\u8BDD\u7BA1\u7406\uFF09\u3001\u767B\u5F55\u6001 token\u3001\u8D26\u53F7\u6807\u8BC6\u4E0E\u8BC4\u5206\u6863\u6848\uFF08\u672C\u5730\u4EE5 Android EncryptedSharedPreferences \u52A0\u5BC6\u5B58\u50A8\uFF09\u3002\n\u4E0A\u8FF0\u4FE1\u606F\u4E3A\u63D0\u4F9B\u6838\u5FC3\u670D\u52A1\u7684\u5408\u540C\u5FC5\u9700\u9879\uFF0C\u60A8\u4F7F\u7528\u8D26\u53F7\u529F\u80FD\u5373\u8868\u793A\u540C\u610F\u3002\u5982\u4E0D\u613F\u63D0\u4F9B\uFF0C\u53EF\u9009\u62E9"\u4E0D\u767B\u5F55\u6A21\u5F0F"\u6216\u6CE8\u9500\u8D26\u53F7\u3002',
  legal_privacy_policy_body_2_2: '\u82E5\u60A8\u4E3B\u52A8\u52FE\u9009"\u8BB0\u4F4F\u5BC6\u7801"\uFF0C\u6211\u4EEC\u4F1A\u5728\u60A8\u8BBE\u5907\u672C\u5730\u4EE5 AES-256-GCM \u52A0\u5BC6\u5F62\u5F0F\u4FDD\u5B58\u7528\u6237\u540D\u4E0E\u5BC6\u7801\uFF08\u975E\u660E\u6587\uFF09\uFF0C\u7528\u4E8E\u4E0B\u6B21\u767B\u5F55\u9884\u586B\u3002\u60A8\u53EF\u968F\u65F6\u5728\u8BBE\u7F6E\u4E2D\u5173\u95ED\u4EE5\u64E6\u9664\u8BE5\u51ED\u636E\u3002',
  legal_privacy_policy_body_2_3: '\u5F53\u60A8\u4E3B\u52A8\u901A\u8FC7"\u53CD\u9988"\u529F\u80FD\u63D0\u4EA4\u610F\u89C1\u65F6\uFF0C\u6211\u4EEC\u4F1A\u6536\u96C6\u60A8\u586B\u5199\u7684\u5185\u5BB9\uFF0C\u4EE5\u53CA\u4E3A\u5B9A\u4F4D\u95EE\u9898\u6240\u9700\u7684\u8BBE\u5907\u578B\u53F7\u3001\u7CFB\u7EDF\u7248\u672C\u7B49\u73AF\u5883\u4FE1\u606F\u4E0E\u60A8\u9644\u52A0\u7684\u622A\u56FE\u3002\u53CD\u9988\u9644\u5E26\u7684\u622A\u56FE\u53EF\u5728\u8BBE\u7F6E\u9875\u5355\u72EC\u5173\u95ED\uFF08\u300C\u53CD\u9988/\u622A\u56FE\u4E0A\u9001\u300D\u5F00\u5173\uFF09\u3002',
  legal_privacy_policy_body_2_4: "\u672C\u5E94\u7528\u63D0\u4F9B\u60AC\u6D6E\u7A97\u6218\u6597\u8F85\u52A9\u529F\u80FD\uFF0C\u9700\u901A\u8FC7\u7CFB\u7EDF MediaProjection \u8FDB\u884C\u5C4F\u5E55\u6355\u83B7\u4EE5\u8BC6\u522B\u6218\u6597\u753B\u9762\u3002\u6355\u83B7\u7684\u753B\u9762\u4EC5\u5728\u60A8\u8BBE\u5907\u672C\u5730\u901A\u8FC7\u672C\u5730 OCR \u6A21\u578B\u8BC6\u522B\uFF0C\u4E0D\u4F1A\u4E0A\u4F20\u81F3\u4EFB\u4F55\u670D\u52A1\u5668\u3002\u60A8\u53EF\u968F\u65F6\u5728\u7CFB\u7EDF\u4E2D\u64A4\u56DE\u60AC\u6D6E\u7A97\u4E0E\u622A\u5C4F\u6743\u9650\u3002",
  legal_privacy_policy_body_2_5: "\u60A8\u767B\u5F55\u540E\u8FDB\u884C\u5BF9\u6218\u65F6\uFF0C\u6211\u4EEC\u4F1A\u6536\u96C6\u5E76\u4E0A\u4F20\uFF1A\u8131\u654F\u5BF9\u5C40\u7EDF\u8BA1\uFF08\u5BF9\u6218\u7ED3\u679C\u3001\u56DE\u5408\u6570\u3001\u5BF9\u5C40\u7C7B\u578B\u3001\u53D1\u751F\u65F6\u95F4\uFF0C\u4E0A\u4F20\u524D\u53BB\u9664\u8EAB\u4EFD\u4FE1\u606F\uFF09\u3001\u9010\u56DE\u5408\u8FC7\u7A0B\u4E8B\u4EF6\u3001\u9010\u56DE\u5408 312 \u7EF4\u72B6\u6001\u7279\u5F81\uFF08\u6570\u503C\u5411\u91CF\uFF0C\u4E0D\u542B\u6587\u672C\uFF09\u3002\n\u4E0A\u8FF0\u6570\u636E\u5C5E\u4E8E\u63D0\u4F9B\u5BF9\u6218\u5206\u6790\u670D\u52A1\u7684\u5408\u540C\u5FC5\u9700\u9879\uFF1B\u4E0A\u4F20\u7EDF\u4E00\u53D7\u60A8\u5BF9\u300A\u9690\u79C1\u653F\u7B56\u300B\u7684\u540C\u610F\u72B6\u6001\u63A7\u5236\uFF1A\u6CE8\u518C\u65F6\u9700\u5355\u72EC\u52FE\u9009\uFF0C\u53EF\u5728\u300C\u8BBE\u7F6E \u2192 \u9690\u79C1\u8BBE\u7F6E \u2192 \u9690\u79C1\u653F\u7B56\u300D\u4E2D\u64A4\u56DE\u540C\u610F\uFF0C\u64A4\u56DE\u540E\u7ACB\u5373\u505C\u6B62\u4E0A\u4F20\u5E76\u6E05\u7A7A\u672C\u7AEF\u5F85\u4E0A\u4F20\u961F\u5217\uFF1B\u64A4\u56DE\u524D\u5DF2\u540C\u610F\u671F\u95F4\u4EA7\u751F\u7684\u6570\u636E\u5C06\u4FDD\u7559\u7528\u4E8E\u7EDF\u8BA1\u805A\u5408\u3002",
  legal_privacy_policy_body_2_6: "\u4E3A\u6392\u67E5\u4E0E\u4FEE\u590D\u95EE\u9898\uFF0C\u5E94\u7528\u53D1\u751F\u9519\u8BEF\u6216\u5D29\u6E83\u65F6\u4F1A\u5728\u8BBE\u5907\u672C\u5730\u6682\u5B58\u540E\u6279\u91CF\u4E0A\u62A5\uFF1A\u8BBE\u5907\u64CD\u4F5C\u7CFB\u7EDF\u7248\u672C\u3001\u5E94\u7528\u7248\u672C\u3001\u8BBE\u5907\u578B\u53F7\u3001\u9519\u8BEF\u6D88\u606F\u4E0E\u5D29\u6E83\u5806\u6808\u3001\u533F\u540D\u8BBE\u5907\u6807\u8BC6\uFF08\u9996\u6B21\u751F\u6210\u3001\u968F\u673A\u4E14\u4E0D\u5305\u542B\u4E2A\u4EBA\u4FE1\u606F\uFF09\u3001\u5DF2\u767B\u5F55\u72B6\u6001\u4E0B\u7684\u8D26\u53F7\u6807\u8BC6\u3002\u4E0A\u62A5\u533F\u540D\u8FDB\u884C\uFF08\u65E0\u9700\u767B\u5F55\u4E5F\u4F1A\u5728\u5D29\u6E83\u65F6\u4E0A\u62A5\uFF09\uFF0C\u4EC5\u7528\u4E8E\u95EE\u9898\u5B9A\u4F4D\uFF0C\u4E0D\u91C7\u96C6\u60A8\u7684\u8F93\u5165\u5185\u5BB9\u3001\u804A\u5929\u8BB0\u5F55\u7B49\u3002",
  legal_privacy_policy_body_2_7: "\u7ECF\u60A8\u663E\u5F0F\u6388\u6743\u540E\uFF0C\u53EF\u5C06\u6E38\u620F\u6218\u6597\u753B\u9762\uFF08\u8BC6\u522B\u5E27\u4E0E\u8BC6\u522B\u6807\u7B7E\uFF09\u6279\u91CF\u4E0A\u4F20\u81F3 Cloudflare R2\uFF0C\u7528\u4E8E\u6301\u7EED\u6539\u8FDB AI \u5BF9\u6218\u6C34\u5E73\u3002\u8BE5\u529F\u80FD\u9ED8\u8BA4\u5173\u95ED\uFF0C\u542F\u7528\u9700\u672C\u7AEF\u5F00\u5173\u4E0E\u670D\u52A1\u7AEF\u603B\u5F00\u5173\u540C\u65F6\u5F00\u542F\uFF08\u53CC\u91CD\u95E8\u7981\uFF09\uFF1B\u4EC5\u91C7\u96C6\u6E38\u620F\u6218\u6597\u753B\u9762\uFF0C\u4E0D\u91C7\u96C6\u8EAB\u4EFD\u3001\u804A\u5929\u6216\u5176\u4ED6\u5E94\u7528\u5185\u5BB9\uFF0C\u8BBE\u5907\u6807\u8BC6\u4EE5\u54C8\u5E0C\u524D\u7F00\u8131\u654F\u3002\u53EF\u968F\u65F6\u5728\u8BBE\u7F6E\u4E2D\u64A4\u56DE\uFF0C\u64A4\u56DE\u540E\u505C\u6B62\u91C7\u96C6\u5E76\u5220\u9664\u672C\u7AEF\u5DF2\u6682\u5B58\u6837\u672C\u3002",
  legal_privacy_policy_body_2_8: "\u4E3A\u8BAD\u7EC3\u4E0E\u6807\u5B9A\u6218\u6597\u753B\u9762\u8BC6\u522B\u6A21\u578B\uFF0C\u7ECF\u60A8\u663E\u5F0F\u6388\u6743\u540E\uFF0C\u4F1A\u5C06\u6E38\u620F\u6218\u6597\u753B\u9762\u7684\u8BC6\u522B\u7ED3\u679C\uFF08\u5404\u69FD\u4F4D\u7CBE\u7075\u540D\u79F0\u3001\u5F62\u6001\u4E0E\u7F6E\u4FE1\u5EA6\uFF09\u53CA\u8BC6\u522B\u5E27\u622A\u56FE\uFF0C\u8FDE\u540C\u573A\u666F\u4FE1\u606F\u4E0E\u8131\u654F\u8BBE\u5907\u6807\u8BC6\uFF08\u54C8\u5E0C\u524D\u7F00\uFF09\u4E0A\u4F20\u81F3\u81EA\u6709\u670D\u52A1\u5668\u3002\u8BE5\u529F\u80FD\u9ED8\u8BA4\u5173\u95ED\uFF0C\u542F\u7528\u540C\u6837\u9700\u53CC\u91CD\u95E8\u7981\uFF0C\u53EF\u968F\u65F6\u5728\u8BBE\u7F6E\u4E2D\u64A4\u56DE\u3002",
  legal_privacy_policy_body_3: "\u2022 INTERNET\uFF1A\u8D26\u53F7\u3001\u540C\u6B65\u3001\u53CD\u9988\u7B49\u7F51\u7EDC\u529F\u80FD\uFF1B\n\u2022 SYSTEM_ALERT_WINDOW\uFF1A\u60AC\u6D6E\u7A97\u6218\u6597\u8F85\u52A9\uFF1B\n\u2022 FOREGROUND_SERVICE / FOREGROUND_SERVICE_MEDIA_PROJECTION\uFF1A\u524D\u53F0\u622A\u5C4F\u670D\u52A1\uFF1B\n\u2022 FOREGROUND_SERVICE_SPECIAL_USE\uFF1A\u60AC\u6D6E\u7403\u524D\u53F0\u670D\u52A1\uFF08\u6218\u6597\u8BC6\u522B/\u8BB0\u5F55\u5E38\u9A7B\uFF09\uFF1B\n\u2022 POST_NOTIFICATIONS\uFF1A\u63A8\u9001\u901A\u77E5\u3002",
  legal_privacy_policy_body_4: '\u2022 \u5B58\u50A8\u5730\u70B9\uFF1A\u8D26\u53F7\u3001\u5BF9\u5C40\u4E0E\u53CD\u9988\u7B49\u6570\u636E\u5B58\u4E8E\u81EA\u6709\u670D\u52A1\u5668\uFF1B"\u63A8\u9001\u6807\u8BC6"\u6837\u672C\u5B58\u4E8E\u81EA\u6709\u670D\u52A1\u5668\uFF1B"\u6837\u672C\u8D21\u732E"\u753B\u9762\u5B58\u4E8E Cloudflare R2\uFF1B\u672C\u5730\u51ED\u636E\u4E0E\u7F13\u5B58\u5B58\u4E8E\u8BBE\u5907\u52A0\u5BC6\u5B58\u50A8\u3002\n\u2022 \u5B58\u50A8\u671F\u9650\uFF1A\u4EC5\u5728\u5B9E\u73B0\u672C\u653F\u7B56\u6240\u8FF0\u76EE\u7684\u6240\u5FC5\u9700\u7684\u671F\u9650\u5185\u4FDD\u7559\uFF1B\u60A8\u64A4\u56DE\u76F8\u5173\u540C\u610F\u6216\u6CE8\u9500\u8D26\u53F7\u540E\uFF0C\u5C06\u5728\u5408\u7406\u671F\u9650\u5185\u5220\u9664\u6216\u533F\u540D\u5316\u5904\u7406\u76F8\u5E94\u6570\u636E\uFF08\u6CD5\u5F8B\u6CD5\u89C4\u8981\u6C42\u4FDD\u7559\u7684\u60C5\u5F62\u9664\u5916\uFF09\u3002\n\u2022 \u7B2C\u4E09\u65B9\u5171\u4EAB\uFF1A\u4EC5\u5728\u60A8\u6388\u6743"\u6837\u672C\u8D21\u732E"\u65F6\uFF0C\u6218\u6597\u753B\u9762\u5B58\u50A8\u81F3 Cloudflare R2\u3002\u6211\u4EEC\u4E0D\u4F1A\u5411\u5E7F\u544A\u5546\u51FA\u552E\u60A8\u7684\u4E2A\u4EBA\u4FE1\u606F\u3002\n\u2022 \u516C\u5F00\u62AB\u9732\uFF1A\u9664\u6CD5\u5F8B\u6CD5\u89C4\u8981\u6C42\u6216\u60A8\u53E6\u884C\u540C\u610F\u5916\uFF0C\u6211\u4EEC\u4E0D\u5171\u4EAB\u60A8\u7684\u4E2A\u4EBA\u4FE1\u606F\u3002',
  legal_privacy_policy_body_5: '\u60A8\u53EF\u901A\u8FC7\u8BBE\u7F6E\u9875\u6216\u8054\u7CFB\u90AE\u7BB1\u884C\u4F7F\uFF1A\u67E5\u9605/\u590D\u5236\u8D26\u53F7\u4FE1\u606F\u3001\u66F4\u6B63\u4E0D\u51C6\u786E\u4FE1\u606F\u3001\u5220\u9664\u4E2A\u4EBA\u4FE1\u606F\u3001\u64A4\u56DE\u540C\u610F\uFF08\u5BF9"\u8BB0\u4F4F\u5BC6\u7801""\u53CD\u9988/\u622A\u56FE""\u6837\u672C\u8D21\u732E""\u63A8\u9001\u6807\u8BC6"\u7B49\u53EF\u7EC6\u7C92\u5EA6\u64A4\u56DE\uFF0C\u5BF9\u5C40\u7EDF\u8BA1\u7684\u4E0A\u4F20\u968F\u300A\u9690\u79C1\u653F\u7B56\u300B\u6574\u4F53\u540C\u610F\u64A4\u56DE\u800C\u505C\u6B62\uFF09\u3001\u6CE8\u9500\u8D26\u53F7\u3001\u8F6C\u79FB\u4E2A\u4EBA\u4FE1\u606F\uFF08\u5982\u6280\u672F\u53EF\u884C\uFF09\u3002\n\u64A4\u56DE\u540C\u610F\u4E0D\u5F71\u54CD\u64A4\u56DE\u524D\u5DF2\u8FDB\u884C\u7684\u5904\u7406\u6D3B\u52A8\u7684\u6548\u529B\u3002',
  legal_privacy_policy_body_6: "\u82E5\u60A8\u672A\u6EE1 18 \u5468\u5C81\uFF0C\u8BF7\u5728\u76D1\u62A4\u4EBA\u966A\u540C\u4E0B\u9605\u8BFB\u672C\u653F\u7B56\u5E76\u4F7F\u7528\u672C\u5E94\u7528\u3002\u6211\u4EEC\u4E0D\u4F1A\u6545\u610F\u6536\u96C6\u672A\u6210\u5E74\u4EBA\u7684\u4E2A\u4EBA\u4FE1\u606F\uFF1B\u5982\u53D1\u73B0\u8BEF\u6536\u96C6\uFF0C\u5C06\u53CA\u65F6\u5220\u9664\u3002",
  legal_privacy_policy_body_7: "\u6211\u4EEC\u53EF\u80FD\u9002\u65F6\u4FEE\u8BA2\u672C\u653F\u7B56\u3002\u91CD\u5927\u53D8\u66F4\u5C06\u901A\u8FC7\u5E94\u7528\u5185\u516C\u544A\u6216\u5F39\u7A97\u901A\u77E5\u60A8\uFF0C\u5E76\u5728\u751F\u6548\u524D\u5F81\u5F97\u5FC5\u8981\u540C\u610F\u3002",
  legal_privacy_policy_body_8: "\u5982\u60A8\u5BF9\u672C\u653F\u7B56\u6216\u4E2A\u4EBA\u4FE1\u606F\u5904\u7406\u6709\u4EFB\u4F55\u7591\u95EE\u3001\u6295\u8BC9\uFF0C\u8BF7\u901A\u8FC7\u4EE5\u4E0B\u65B9\u5F0F\u8054\u7CFB\uFF1A\n\u90AE\u7BB1\uFF1A[\u9690\u79C1\u8054\u7CFB\u90AE\u7BB1]\u3002\u6211\u4EEC\u5C06\u5728\u5408\u7406\u671F\u9650\u5185\u56DE\u590D\u3002",
  about_title: "\u5173\u4E8E",
  about_back: "\u8FD4\u56DE",
  about_app_name: "\u6D1B\u5955\u5BF9\u6218\u5E73\u53F0",
  about_version_format: "App \u7248\u672C\uFF1Av{{version}}",
  about_pack_version_format: "\u6570\u636E\u5305\u7248\u672C\uFF1Av{{version}}",
  about_invite: "\u9080\u8BF7\u6709\u793C",
  about_feature_intro: "\u529F\u80FD\u4ECB\u7ECD",
  about_feedback: "\u53CD\u9988",
  about_bug_report: "Bug \u62A5\u544A",
  about_announcements: "\u66F4\u65B0\u516C\u544A",
  about_check_update: "\u68C0\u67E5\u66F4\u65B0",
  about_support_author: "\u652F\u6301\u4F5C\u8005",
  about_legal_service: "\u8F6F\u4EF6\u8BB8\u53EF\u53CA\u670D\u52A1\u534F\u8BAE",
  about_privacy_summary: "\u9690\u79C1\u4FDD\u62A4\u6307\u5F15\u6458\u8981",
  about_privacy_guide: "\u9690\u79C1\u4FDD\u62A4\u6307\u5F15",
  about_footer_contact: "\u8054\u7CFB\u65B9\u5F0F\uFF1AB\u7AD9 \u5510\u7166\u548C",
  about_footer_icp: "ICP\u5907\u6848\u53F7\uFF1A\u5F85\u586B\u5199",
  about_footer_algorithm: "\u7B97\u6CD5\u5907\u6848\u4FE1\u606F\uFF1A\u5F85\u586B\u5199",
  about_dismiss: "\u4E86\u89E3\u4E86",
  about_got_it: "\u77E5\u9053\u4E86",
  about_feature_showdown_title: "Showdown \u5BF9\u6218",
  about_feature_showdown_desc: "\u8FD8\u539F\u6D1B\u514B\u738B\u56FD\u5BF9\u6218\u89C4\u5219\uFF0C\u5B9E\u65F6\u5339\u914D\u5BF9\u624B",
  about_feature_tools_title: "\u5DE5\u5177",
  about_feature_tools_desc: "\u652F\u6301\u6A21\u7CCA\u641C\u7D22\u3001\u591A\u6761\u4EF6\u67E5\u8BE2",
  about_feature_pokedex_title: "\u7CBE\u7075\u3001\u6280\u80FD\u56FE\u9274",
  about_feature_pokedex_desc: "\u5168\u6280\u80FD\u5E93",
  about_feature_calc_title: "\u4F24\u5BB3\u8BA1\u7B97\u5668",
  about_feature_calc_desc: "\u7CBE\u786E\u8BA1\u7B97\u6280\u80FD\u4F24\u5BB3",
  about_feature_speed_title: "\u901F\u5EA6\u7EBF",
  about_feature_speed_desc: "\u652F\u6301\u6309\u7167\u5F62\u6001\u7B49\u7EF4\u5EA6\u67E5\u770B",
  about_feature_team_title: "\u9635\u5BB9\u914D\u7F6E",
  about_feature_team_desc: "\u652F\u6301\u56FE\u7247\u3001\u9635\u5BB9\u7801\u5BFC\u5165\u5BFC\u51FA",
  about_feature_type_chart_title: "\u5C5E\u6027\u514B\u5236\u8868",
  about_feature_type_chart_desc: "\u53EF\u89C6\u5316\u5C5E\u6027\u514B\u5236\u5173\u7CFB",
  about_feature_other_title: "\u5176\u4ED6\u529F\u80FD",
  about_feature_other_desc: "\u656C\u8BF7\u671F\u5F85\u2026\u2026",
  about_privacy_collect_title: "\u6536\u96C6\u7684\u4FE1\u606F",
  about_privacy_local_title: "\u672C\u5730\u5904\u7406",
  about_privacy_consent_title: "\u540C\u610F\u4E0E\u64A4\u56DE",
  about_privacy_rights_title: "\u60A8\u7684\u6743\u5229",
  about_privacy_contact_title: "\u8054\u7CFB\u6211\u4EEC",
  about_checking_update: "\u6B63\u5728\u68C0\u67E5\u66F4\u65B0\u2026",
  about_check_update_latest: "\u5F53\u524D\u5DF2\u662F\u6700\u65B0\u7248\u672C\u3002",
  about_check_update_found: "\u53D1\u73B0\u65B0\u7248\u672C\uFF1A{{buildId}}\uFF0C\u5373\u5C06\u5237\u65B0\u9875\u9762",
  about_check_update_failed: "\u68C0\u67E5\u5931\u8D25\uFF1A{{message}}",
  about_legal_not_provided: "\u6682\u672A\u63D0\u4F9B\uFF0C\u656C\u8BF7\u671F\u5F85\u3002",
  article_editor_title: "\u7F16\u8F91\u6587\u7AE0",
  article_editor_publish: "\u53D1\u5E03",
  article_editor_confirm: "\u786E\u5B9A",
  article_editor_publish_reward_format: "{{base}}\uFF0C\u53D1\u5E03\u5956\u52B1 +{{amount}} \u6D1B\u5955\u5E01",
  article_editor_title_label: "\u6807\u9898",
  article_editor_title_hint: "\u8F93\u5165\u6587\u7AE0\u6807\u9898\u2026",
  article_editor_cover_label: "\u5C01\u9762\u56FE\u7247",
  article_editor_add_cover: "\u6DFB\u52A0\u5C01\u9762",
  article_editor_click_to_add_cover: "\u70B9\u51FB\u6DFB\u52A0\u5C01\u9762",
  article_editor_content_label: "\u6B63\u6587\u5185\u5BB9",
  article_editor_char_count_format: "{{num}} \u5B57",
  article_editor_toolbar_bold: "\u7C97\u4F53",
  article_editor_toolbar_italic: "\u659C\u4F53",
  article_editor_toolbar_underline: "\u4E0B\u5212\u7EBF",
  article_editor_toolbar_heading1: "\u6807\u9898 1",
  article_editor_toolbar_heading2: "\u6807\u9898 2",
  article_editor_toolbar_quote: "\u5F15\u7528",
  article_editor_toolbar_list: "\u5217\u8868",
  article_editor_tag_label: "\u6807\u7B7E",
  article_editor_remove_tag_format: "\u79FB\u9664\u6807\u7B7E {{tag}}",
  article_editor_tag_input_hint: "\u8F93\u5165\u6807\u7B7E\u540E\u6309\u56DE\u8F66\u6DFB\u52A0\u2026",
  article_editor_add_tag: "\u6DFB\u52A0\u6807\u7B7E",
  article_editor_summary_label: "\u6458\u8981\uFF08\u53EF\u9009\uFF09",
  article_editor_summary_hint: "\u7B80\u77ED\u63CF\u8FF0\u6587\u7AE0\u5185\u5BB9\uFF0C\u7559\u7A7A\u5C06\u81EA\u52A8\u4ECE\u6B63\u6587\u751F\u6210",
  article_editor_reward_suffix: " \xB7 \u5956\u52B1 +{{amount}} \u6D1B\u5955\u5E01",
  support_title: "\u652F\u6301\u4F5C\u8005",
  support_app_name: "\u6D1B\u5955\u5BF9\u6218\u5E73\u53F0",
  support_developer_info: "\u5F00\u53D1\u8005\uFF1A\u6D1B\u5955\u5DE5\u4F5C\u5BA4",
  support_thanks_subtitle: "\u611F\u8C22\u4F60\u7684\u4F7F\u7528\u4E0E\u652F\u6301",
  support_rate_title: "\u597D\u8BC4\u652F\u6301",
  support_rate_heading: "\u4E94\u661F\u597D\u8BC4",
  support_rate_desc: "\u5728\u5E94\u7528\u5546\u5E97\u7ED9\u4E2A\u597D\u8BC4\uFF0C\u662F\u5BF9\u6211\u4EEC\u6700\u5927\u7684\u9F13\u52B1",
  support_rate_arrow: "\u524D\u5F80",
  support_sponsor_title: "\u8D5E\u52A9\u5F00\u53D1",
  support_sponsor_heading: "\u8BF7\u5F00\u53D1\u8005\u559D\u676F\u5496\u5561",
  support_sponsor_desc: "\u4F60\u7684\u8D5E\u52A9\u5C06\u7528\u4E8E\u670D\u52A1\u5668\u7EF4\u62A4\u4E0E\u6301\u7EED\u5F00\u53D1",
  support_select_amount: "\u9009\u62E9\u91D1\u989D",
  support_custom_amount_label: "\u8F93\u5165\u91D1\u989D\uFF08\u5143\uFF09",
  support_sponsor_button_format: "\u8D5E\u52A9 {{amount}} \u5143",
  support_share_title: "\u63A8\u8350\u7ED9\u597D\u53CB",
  support_share_intent_text: "\u63A8\u8350\u4F60\u4F7F\u7528\u300C\u6D1B\u5955\u5BF9\u6218\u5E73\u53F0\u300D\u2014\u2014 \u4E00\u6B3E\u597D\u7528\u7684\u7CBE\u7075\u5BF9\u6218\u8F85\u52A9\u5DE5\u5177\uFF01\n\u4E0B\u8F7D\u94FE\u63A5\uFF1Ahttps://loyshowdown.com/download",
  support_share_chooser: "\u5206\u4EAB\u7ED9",
  support_share_heading: "\u5206\u4EAB\u7ED9\u597D\u53CB",
  support_share_desc: "\u5C06\u5E94\u7528\u63A8\u8350\u7ED9\u8EAB\u8FB9\u7684\u670B\u53CB",
  support_share_arrow: "\u5206\u4EAB",
  support_thanks_title: "\u611F\u8C22\u4F60\u7684\u652F\u6301\uFF01",
  support_thanks_desc: "\u6BCF\u4E00\u4EFD\u9F13\u52B1\u90FD\u662F\u6211\u4EEC\u6301\u7EED\u524D\u8FDB\u7684\u52A8\u529B\uFF0C\n\u6D1B\u5955\u5DE5\u4F5C\u5BA4\u5C06\u7EE7\u7EED\u52AA\u529B\u4E3A\u4F60\u5E26\u6765\u66F4\u597D\u7684\u4F53\u9A8C\u3002",
  support_qr_title: "\u6536\u6B3E\u7801",
  support_qr_wechat: "\u5FAE\u4FE1\u6536\u6B3E\u7801",
  support_qr_alipay: "\u652F\u4ED8\u5B9D\u6536\u6B3E\u7801",
  support_qr_wechat_placeholder: "\u5FAE\u4FE1\u6536\u6B3E\u7801\u6682\u672A\u63D0\u4F9B",
  support_qr_alipay_placeholder: "\u652F\u4ED8\u5B9D\u6536\u6B3E\u7801\u6682\u672A\u63D0\u4F9B",
  chat_unknown_user: "\u672A\u77E5\u7528\u6237",
  chat_status_online: "\u5728\u7EBF",
  chat_cd_back: "\u8FD4\u56DE",
  chat_cd_refresh: "\u5237\u65B0",
  chat_cd_settings: "\u804A\u5929\u8BBE\u7F6E",
  chat_input_placeholder: "\u8F93\u5165\u6D88\u606F\u2026",
  chat_cd_send: "\u53D1\u9001",
  chat_recall_title: "\u64A4\u56DE\u6D88\u606F",
  chat_recall_message: "\u64A4\u56DE\u540E\u53CC\u65B9\u90FD\u5C06\u770B\u4E0D\u5230\u8FD9\u6761\u6D88\u606F\u3002\u786E\u5B9A\u64A4\u56DE\u5417\uFF1F",
  chat_recall_confirm: "\u64A4\u56DE",
  chat_recall_cancel: "\u53D6\u6D88",
  chat_recalled_text: "\u6D88\u606F\u5DF2\u64A4\u56DE",
  chat_empty_hint: "\u5F00\u59CB\u4F60\u4EEC\u7684\u5BF9\u8BDD\u5427",
  chat_load_failed: "\u6D88\u606F\u52A0\u8F7D\u5931\u8D25",
  chat_retry: "\u91CD\u8BD5",
  feedback_title: "\u53CD\u9988",
  feedback_back: "\u8FD4\u56DE",
  feedback_confirm: "\u786E\u5B9A",
  feedback_tab_submit: "\u63D0\u4EA4\u53CD\u9988",
  feedback_tab_mine: "\u6211\u7684\u63D0\u4EA4",
  feedback_login_required_title: "\u767B\u5F55\u540E\u63D0\u4EA4\u53CD\u9988",
  feedback_login_required_desc: "\u767B\u5F55\u8D26\u53F7\u540E\u53EF\u63D0\u4EA4\u6570\u636E\u9519\u8BEF\u3001\u754C\u9762\u95EE\u9898\u6216\u529F\u80FD\u5EFA\u8BAE",
  feedback_go_login: "\u53BB\u767B\u5F55",
  feedback_section_content: "\u53CD\u9988\u5185\u5BB9 *",
  feedback_content_placeholder: "\u8BF7\u63CF\u8FF0\u4F60\u9047\u5230\u7684\u95EE\u9898\u6216\u5EFA\u8BAE...",
  feedback_section_type: "\u53CD\u9988\u7C7B\u578B *",
  feedback_section_screenshot: "\u622A\u56FE\uFF08\u53EF\u9009\uFF09",
  feedback_screenshot_limit: "\u6700\u591A {{count}} \u5F20\uFF0C\u5355\u5F20 \u2264 2MB",
  feedback_add_screenshot: "\u6DFB\u52A0\u622A\u56FE",
  feedback_delete_screenshot: "\u5220\u9664\u622A\u56FE",
  feedback_submit: "\u63D0\u4EA4\u53CD\u9988",
  feedback_submitting: "\u63D0\u4EA4\u4E2D\u2026",
  feedback_load_failed: "\u52A0\u8F7D\u5931\u8D25",
  feedback_retry: "\u91CD\u8BD5",
  feedback_empty_title: "\u6682\u65E0\u63D0\u4EA4\u8BB0\u5F55",
  feedback_empty_hint: "\u5728\u300C\u63D0\u4EA4\u53CD\u9988\u300DTab \u4E2D\u63D0\u4EA4\u53CD\u9988\n\u6216\u5728\u7CBE\u7075/\u6280\u80FD\u8BE6\u60C5\u9875\u63D0\u4EA4\u6570\u636E\u63D0\u6848",
  feedback_admin_note: "\u7BA1\u7406\u5458\uFF1A{{note}}",
  feedback_acting: "\u64CD\u4F5C\u4E2D\u2026",
  feedback_confirm_resolved: "\u786E\u8BA4\u5DF2\u89E3\u51B3",
  feedback_unresolved: "\u672A\u89E3\u51B3",
  feedback_possible_duplicate: "\u53EF\u80FD\u4E0E #{{id}} \u91CD\u590D",
  timeline_filter_all: "\u5168\u90E8",
  timeline_filter_feedback: "\u53CD\u9988",
  timeline_filter_proposal: "\u63D0\u6848",
  feedback_env_info_hint: "\u63D0\u4EA4\u65F6\u5C06\u81EA\u52A8\u9644\u5E26\u8BBE\u5907\u73AF\u5883\u4FE1\u606F\uFF08App \u7248\u672C\u3001\u8BBE\u5907\u578B\u53F7\u3001\u7CFB\u7EDF\u7248\u672C\u3001\u7F51\u7EDC\u72B6\u6001\uFF09\uFF0C\u5E2E\u52A9\u5F00\u53D1\u8005\u66F4\u5FEB\u5B9A\u4F4D\u95EE\u9898",
  article_detail_title: "\u6587\u7AE0\u8BE6\u60C5",
  article_detail_deleted: "\u6587\u7AE0\u5DF2\u5220\u9664",
  article_detail_login_title_format: "\u767B\u5F55\u540E{{action}}",
  article_detail_login_desc_format: "\u533F\u540D\u7528\u6237\u53EF\u6D4F\u89C8\u6587\u7AE0\u8BE6\u60C5\uFF0C{{action}}\u9700\u8981\u767B\u5F55\u8D26\u53F7\u3002",
  article_detail_go_login: "\u53BB\u767B\u5F55",
  article_detail_cancel: "\u53D6\u6D88",
  article_detail_block_title: "\u52A0\u5165\u9ED1\u540D\u5355",
  article_detail_block_desc_format: "\u62C9\u9ED1 {{name}} \u540E\uFF0C\u5BF9\u65B9\u53D1\u5E03\u7684\u9635\u5BB9\u5C06\u4E0D\u518D\u51FA\u73B0\u5728\u5E7F\u573A\u3002\n\n\u786E\u5B9A\u8981\u62C9\u9ED1\u8BE5\u7528\u6237\u5417\uFF1F",
  article_detail_block_confirm: "\u786E\u5B9A\u62C9\u9ED1",
  article_detail_block_cancel: "\u53D6\u6D88",
  article_detail_delete_comment_title: "\u5220\u9664\u8BC4\u8BBA",
  article_detail_delete_comment_desc: "\u786E\u5B9A\u8981\u5220\u9664\u8FD9\u6761\u8BC4\u8BBA\u5417\uFF1F",
  article_detail_delete_comment_confirm: "\u5220\u9664",
  article_detail_delete_comment_cancel: "\u53D6\u6D88",
  article_detail_back: "\u8FD4\u56DE",
  article_detail_edit: "\u7F16\u8F91",
  article_detail_delete: "\u5220\u9664",
  article_detail_like: "\u70B9\u8D5E",
  article_detail_share_default_title: "\u6D1B\u5955\u5BF9\u6218\u6587\u7AE0",
  article_detail_share_text_format: "\u300A{{title}}\u300B",
  article_detail_share_chooser: "\u5206\u4EAB\u6587\u7AE0",
  article_detail_share: "\u5206\u4EAB",
  article_detail_load_failed: "\u52A0\u8F7D\u5931\u8D25",
  article_detail_retry: "\u91CD\u8BD5",
  article_detail_unknown_author: "\u672A\u77E5\u4F5C\u8005",
  article_detail_comments_format: "\u8BC4\u8BBA\uFF08{{count}}\uFF09",
  article_detail_stat_views: "\u6D4F\u89C8",
  article_detail_stat_likes: "\u70B9\u8D5E",
  article_detail_stat_comments: "\u8BC4\u8BBA",
  article_detail_stat_shares: "\u5206\u4EAB",
  article_detail_delete_article_title: "\u5220\u9664\u6587\u7AE0",
  article_detail_delete_article_desc: "\u5220\u9664\u540E\u6587\u7AE0\u5C06\u65E0\u6CD5\u6062\u590D\uFF0C\u8BC4\u8BBA\u4E5F\u4F1A\u4E00\u5E76\u5220\u9664\u3002\n\n\u786E\u5B9A\u8981\u5220\u9664\u8FD9\u7BC7\u6587\u7AE0\u5417\uFF1F",
  article_detail_delete_article_confirm: "\u786E\u5B9A\u5220\u9664",
  article_detail_delete_article_cancel: "\u53D6\u6D88",
  article_edit_title_new: "\u5199\u6587\u7AE0",
  article_edit_title_edit: "\u7F16\u8F91\u6587\u7AE0",
  article_edit_label_title: "\u6807\u9898",
  article_edit_placeholder_title: "\u8BF7\u8F93\u5165\u6587\u7AE0\u6807\u9898",
  article_edit_label_category: "\u5206\u7C7B",
  article_edit_category_guide: "\u653B\u7565",
  article_edit_category_column: "\u4E13\u680F",
  article_edit_label_summary: "\u6458\u8981\uFF08\u53EF\u9009\uFF09",
  article_edit_placeholder_summary: "\u7B80\u77ED\u63CF\u8FF0\u6587\u7AE0\u5185\u5BB9\uFF0C\u7559\u7A7A\u5C06\u81EA\u52A8\u4ECE\u6B63\u6587\u751F\u6210",
  article_edit_label_tags: "\u6807\u7B7E",
  article_edit_placeholder_tag_input: "\u8F93\u5165\u6807\u7B7E\u540E\u56DE\u8F66\u6DFB\u52A0\uFF0C\u5982\uFF1A\u5BF9\u6218",
  article_edit_add_tag: "\u6DFB\u52A0\u6807\u7B7E",
  article_edit_remove_tag_format: "\u79FB\u9664\u6807\u7B7E {{tag}}",
  article_edit_label_content: "\u6B63\u6587\u5185\u5BB9",
  article_edit_word_count_format: "\u5DF2\u5199 {{count}} \u5B57",
  article_edit_placeholder_content: "\u6B63\u6587\uFF08\u652F\u6301 Markdown \u8BED\u6CD5\uFF09",
  article_edit_save_draft: "\u4FDD\u5B58\u8349\u7A3F",
  article_edit_publish: "\u53D1\u5E03",
  article_edit_coin_reward_format: "{{base}}\uFF0C\u53D1\u5E03\u5956\u52B1 +{{amount}} \u6D1B\u5955\u5E01",
  article_edit_publish_success: "\u53D1\u5E03\u6210\u529F",
  article_edit_draft_saved: "\u8349\u7A3F\u5DF2\u4FDD\u5B58",
  article_edit_publish_failed: "\u53D1\u5E03\u5931\u8D25",
  article_edit_err_title_required: "\u8BF7\u8F93\u5165\u6807\u9898",
  article_edit_err_draft_title_required: "\u8349\u7A3F\u81F3\u5C11\u9700\u8981\u6807\u9898",
  article_edit_err_content_required: "\u53D1\u5E03\u6587\u7AE0\u9700\u8981\u6B63\u6587\u5185\u5BB9",
  user_profile_title_own: "\u6211\u7684\u4E3B\u9875",
  user_profile_title_others: "\u7528\u6237\u4E3B\u9875",
  user_profile_back: "\u8FD4\u56DE",
  user_profile_retry: "\u91CD\u8BD5",
  user_profile_tab_load_failed: "\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  user_profile_operation_failed: "\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u5148\u767B\u5F55\u540E\u91CD\u8BD5",
  user_profile_unknown_user: "\u672A\u77E5\u7528\u6237",
  user_profile_tab_pets: "\u7CBE\u7075",
  user_profile_tab_lineups: "\u9635\u5BB9",
  user_profile_tab_articles: "\u6587\u7AE0",
  user_profile_edit_profile: "\u7F16\u8F91\u8D44\u6599",
  user_profile_following: "\u5DF2\u5173\u6CE8",
  user_profile_follow: "\u5173\u6CE8",
  user_profile_stat_fans: "\u7C89\u4E1D",
  user_profile_stat_following: "\u5173\u6CE8",
  user_profile_stat_likes: "\u83B7\u8D5E",
  user_profile_pets_empty: "\u8FD8\u6CA1\u6709\u6295\u7A3F\u7CBE\u7075\u57F9\u517B",
  user_profile_lineups_empty_own: "\u8FD8\u6CA1\u6709\u5206\u4EAB\u8FC7\u9635\u5BB9",
  user_profile_lineups_empty_others: "\u8BE5\u7528\u6237\u8FD8\u6CA1\u6709\u5206\u4EAB\u9635\u5BB9",
  user_profile_articles_empty: "\u8FD8\u6CA1\u6709\u53D1\u5E03\u6587\u7AE0",
  user_profile_articles_empty_desc: "\u8BE5\u7528\u6237\u8FD8\u6CA1\u6709\u53D1\u5E03\u6587\u7AE0",
  user_profile_block: "\u62C9\u9ED1",
  user_profile_unblock: "\u53D6\u6D88\u62C9\u9ED1",
  user_profile_block_confirm: "\u786E\u5B9A\u62C9\u9ED1\u8BE5\u7528\u6237\uFF1F\u62C9\u9ED1\u540E\u5BF9\u65B9\u5C06\u65E0\u6CD5\u4E0E\u4F60\u4E92\u52A8",
  user_profile_unblock_confirm: "\u786E\u5B9A\u53D6\u6D88\u62C9\u9ED1\u8BE5\u7528\u6237\uFF1F",
  user_profile_block_done: "\u5DF2\u62C9\u9ED1",
  user_profile_unblock_done: "\u5DF2\u53D6\u6D88\u62C9\u9ED1",
  user_profile_article_no_title: "\u65E0\u6807\u9898\u6587\u7AE0",
  user_profile_donor: "LS",
  user_profile_donor_gold: "LS\xB7\u91D1",
  article_title: "\u6587\u7AE0\u4E13\u533A",
  article_category_all: "\u5168\u90E8",
  article_category_guide: "\u653B\u7565",
  article_category_column: "\u4E13\u680F",
  article_search_placeholder: "\u641C\u7D22\u6587\u7AE0\u6807\u9898\u3001\u6458\u8981\u3001\u6807\u7B7E...",
  article_write: "\u5199\u6587\u7AE0",
  article_clear_search: "\u6E05\u9664\u641C\u7D22",
  article_load_failed: "\u52A0\u8F7D\u5931\u8D25",
  article_retry: "\u91CD\u8BD5",
  article_empty: "\u6682\u65E0\u6587\u7AE0",
  article_empty_no_match: "\u6CA1\u6709\u5339\u914D\u7684\u6587\u7AE0\uFF0C\u8BD5\u8BD5\u8C03\u6574\u7B5B\u9009\u6761\u4EF6",
  article_empty_no_published: "\u8FD8\u6CA1\u6709\u4EBA\u53D1\u5E03\u6587\u7AE0\uFF0C\u6765\u5199\u7B2C\u4E00\u7BC7\u5427",
  article_clear_filters: "\u6E05\u9664\u7B5B\u9009",
  article_tag_indicator: "\u6807\u7B7E: #{{tag}}",
  article_clear_tag: "\u6E05\u9664\u6807\u7B7E\u7B5B\u9009",
  article_no_title: "\u65E0\u6807\u9898",
  article_anonymous: "\u533F\u540D\u7528\u6237",
  article_like: "\u70B9\u8D5E",
  article_dislike: "\u70B9\u8E29",
  article_comment: "\u8BC4\u8BBA",
  article_view: "\u6D4F\u89C8",
  anti_harass_title: "\u9632\u9A9A\u6270\u548C\u4E92\u52A8\u4EBA\u7FA4\u8BBE\u7F6E",
  anti_harass_section_short_term: "\u77ED\u671F\u9632\u62A4",
  anti_harass_one_click_title: "\u4E00\u952E\u9632\u9A9A\u6270",
  anti_harass_one_click_desc: "\u5F00\u542F\u540E\uFF0C\u4EC5\u63A5\u6536\u9009\u5B9A\u4EBA\u7FA4\u7684\u79C1\u4FE1\u3001\u8BC4\u8BBA\u548C@\u63D0\u9192",
  anti_harass_duration_label: "\u9632\u62A4\u65F6\u957F",
  anti_harass_duration_7d: "7\u5929",
  anti_harass_duration_30d: "30\u5929",
  anti_harass_duration_permanent: "\u6C38\u4E45",
  anti_harass_audience_label: "\u9632\u62A4\u4EBA\u7FA4",
  anti_harass_expiry_format: "\u5230\u671F\u65F6\u95F4\uFF1A{{time}}",
  anti_harass_permanently_valid: "\u6C38\u4E45\u6709\u6548",
  anti_harass_section_long_term: "\u957F\u671F\u9632\u62A4",
  anti_harass_who_comment: "\u8C01\u53EF\u4EE5\u53D1\u8BC4\u8BBA",
  anti_harass_who_comment_desc: "\u63A7\u5236\u54EA\u4E9B\u4EBA\u53EF\u4EE5\u8BC4\u8BBA\u4F60\u7684\u9635\u5BB9\u548C\u6587\u7AE0",
  anti_harass_who_message: "\u8C01\u53EF\u4EE5\u53D1\u79C1\u4FE1",
  anti_harass_who_message_desc: "\u63A7\u5236\u54EA\u4E9B\u4EBA\u53EF\u4EE5\u7ED9\u4F60\u53D1\u9001\u79C1\u4FE1",
  anti_harass_audience_all: "\u6240\u6709\u4EBA",
  anti_harass_audience_following: "\u5173\u6CE8\u7684\u4EBA",
  anti_harass_audience_mutual: "\u4E92\u76F8\u5173\u6CE8\u7684\u4EBA",
  anti_harass_audience_none: "\u4E0D\u63A5\u6536",
  anti_harass_section_blacklist: "\u9ED1\u540D\u5355\u7BA1\u7406",
  anti_harass_no_blocked_users: "\u6682\u65E0\u62C9\u9ED1\u7528\u6237",
  anti_harass_blocked_time: "\u62C9\u9ED1\u65F6\u95F4\uFF1A{{time}}",
  anti_harass_unblock_title: "\u53D6\u6D88\u62C9\u9ED1",
  anti_harass_unblock_message: "\u786E\u5B9A\u8981\u89E3\u9664\u5BF9\u300C{{name}}\u300D\u7684\u62C9\u9ED1\u5417\uFF1F\u89E3\u9664\u540E\u5BF9\u65B9\u53EF\u4EE5\u518D\u6B21\u8054\u7CFB\u4F60\u3002",
  anti_harass_unblock_confirm: "\u786E\u5B9A\u8981\u53D6\u6D88\u62C9\u9ED1\u8BE5\u7528\u6237\u5417\uFF1F\u53D6\u6D88\u540E\u5BF9\u65B9\u53EF\u4EE5\u518D\u6B21\u4E0E\u4F60\u4E92\u52A8\u3002",
  anti_harass_unblock_button: "\u53D6\u6D88\u62C9\u9ED1",
  anti_harass_scope_option_all: "\u6240\u6709\u4EBA",
  anti_harass_scope_option_following: "\u5173\u6CE8\u7684\u4EBA",
  anti_harass_scope_option_mutual: "\u4E92\u76F8\u5173\u6CE8\u7684\u4EBA",
  anti_harass_scope_option_none: "\u4E0D\u63A5\u6536",
  anti_harass_duration_option_30d: "30\u5929",
  anti_harass_duration_option_permanent: "\u6C38\u4E45",
  match_report_retry_limit: "\u91CD\u8BD5\u4E0A\u9650({{count}}\u6B21)",
  msg_settings_title: "\u6D88\u606F\u8BBE\u7F6E",
  msg_settings_back: "\u8FD4\u56DE",
  msg_settings_scope_all: "\u6240\u6709\u4EBA",
  msg_settings_scope_following: "\u5173\u6CE8\u7684\u4EBA",
  msg_settings_scope_none: "\u4E0D\u63A5\u6536\u4EFB\u4F55\u6D88\u606F\u63D0\u9192",
  msg_settings_follower_on: "\u63A5\u6536\u63D0\u9192",
  msg_settings_follower_never: "\u6C38\u4E0D\u63D0\u9192",
  msg_settings_section_notify_scope: "\u901A\u77E5\u63D0\u9192\u8303\u56F4",
  msg_settings_scope_reply: "\u56DE\u590D\u4E0E@",
  msg_settings_scope_reply_subtitle: "\u63A5\u6536\u54EA\u4E9B\u4EBA\u7684\u56DE\u590D\u4E0E@\u63D0\u9192",
  msg_settings_scope_like: "\u6536\u5230\u559C\u6B22",
  msg_settings_scope_like_subtitle: "\u63A5\u6536\u54EA\u4E9B\u4EBA\u7684\u559C\u6B22\u63D0\u9192",
  msg_settings_section_follower: "\u65B0\u589E\u7C89\u4E1D",
  msg_settings_scope_follower: "\u65B0\u589E\u7C89\u4E1D\u63D0\u9192",
  msg_settings_scope_follower_subtitle: "\u662F\u5426\u63A5\u6536\u65B0\u589E\u7C89\u4E1D\u901A\u77E5",
  msg_settings_section_other: "\u5176\u4ED6\u63D0\u9192",
  msg_settings_official_title: "\u5B98\u65B9\u6D88\u606F",
  msg_settings_official_subtitle: "\u63A5\u6536\u7CFB\u7EDF\u901A\u77E5\u4E0E\u5B98\u65B9\u516C\u544A\u63D0\u9192",
  msg_settings_stranger_title: "\u964C\u751F\u4EBA\u6D88\u606F",
  msg_settings_stranger_subtitle: "\u63A5\u6536\u672A\u5173\u6CE8\u7528\u6237\u7684\u79C1\u4FE1\u63D0\u9192",
  msg_settings_badge_title: "\u9996\u9875\u89D2\u6807",
  msg_settings_badge_subtitle: "\u5728 App \u9996\u9875\u663E\u793A\u672A\u8BFB\u6D88\u606F\u6570\u5B57\u89D2\u6807",
  msg_settings_smart_title: "\u667A\u80FD\u62E6\u622A",
  msg_settings_smart_subtitle: "\u81EA\u52A8\u62E6\u622A\u7591\u4F3C\u9A9A\u6270\u7684\u79C1\u4FE1",
  msg_settings_section_block_words: "\u5C4F\u853D\u8BCD",
  msg_settings_block_words_title: "\u5C4F\u853D\u8BCD\u5217\u8868",
  msg_settings_block_words_subtitle: "\u5305\u542B\u8FD9\u4E9B\u8BCD\u7684\u6D88\u606F\u5C06\u4E0D\u63D0\u9192",
  msg_settings_block_words_placeholder: "\u8F93\u5165\u5C4F\u853D\u8BCD",
  msg_settings_block_words_add: "\u6DFB\u52A0\u5C4F\u853D\u8BCD",
  msg_settings_block_words_delete_format: "\u5220\u9664\u5C4F\u853D\u8BCD {{word}}",
  proposal_my_proposals: "\u6211\u7684\u63D0\u6848",
  proposal_status_all: "\u5168\u90E8",
  proposal_status_pending: "\u5F85\u5BA1\u6838",
  proposal_status_approved: "\u5DF2\u901A\u8FC7",
  proposal_status_rejected: "\u5DF2\u62D2\u7EDD",
  proposal_status_applied: "\u5DF2\u5E94\u7528",
  proposal_status_withdrawn: "\u5DF2\u64A4\u56DE",
  proposal_load_failed: "\u52A0\u8F7D\u5931\u8D25",
  proposal_list_load_failed: "\u63D0\u6848\u5217\u8868\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  proposal_unknown_error: "\u672A\u77E5\u9519\u8BEF",
  proposal_empty: "\u6682\u65E0\u63D0\u6848",
  proposal_empty_filtered: "\u8BE5\u72B6\u6001\u4E0B\u6682\u65E0\u63D0\u6848",
  proposal_empty_hint: "\u5728\u6280\u80FD\u8BE6\u60C5\u9875\u70B9\u51FB\u300C\u53CD\u9988\u300D\u6309\u94AE\u5373\u53EF\u63D0\u4EA4\u6570\u636E\u5EFA\u8BAE",
  proposal_withdraw_title: "\u64A4\u56DE\u63D0\u6848",
  proposal_withdraw_message: "\u786E\u5B9A\u8981\u64A4\u56DE\u63D0\u6848 #{{id}} \u5417\uFF1F\u64A4\u56DE\u540E\u4E0D\u53EF\u6062\u590D\u3002",
  proposal_withdraw_confirm: "\u64A4\u56DE",
  proposal_withdraw_button: "\u64A4\u56DE\u63D0\u6848",
  proposal_withdrawing: "\u64A4\u56DE\u4E2D\u2026",
  proposal_expand: "\u5C55\u5F00",
  proposal_collapse: "\u6536\u8D77",
  proposal_label_target: "\u76EE\u6807",
  proposal_label_pack: "\u6570\u636E\u5305",
  proposal_label_changes: "\u53D8\u66F4",
  proposal_changes_count_format: "{{count}} \u4E2A\u5B57\u6BB5",
  proposal_detail_field_changes: "\u5B57\u6BB5\u53D8\u66F4",
  proposal_detail_reason: "\u63D0\u6848\u7406\u7531",
  proposal_detail_source: "\u6765\u6E90\u5F15\u7528",
  proposal_detail_review: "\u5BA1\u6838\u4FE1\u606F",
  proposal_label_reviewer: "\u5BA1\u6838\u8005",
  proposal_label_review_time: "\u5BA1\u6838\u65F6\u95F4",
  proposal_label_review_note: "\u5BA1\u6838\u5907\u6CE8",
  proposal_detail_applied: "\u5E94\u7528\u4FE1\u606F",
  proposal_label_apply_time: "\u5E94\u7528\u65F6\u95F4",
  proposal_label_release_id: "\u53D1\u5E03 ID",
  proposal_empty_value: "\uFF08\u7A7A\uFF09",
  proposal_submit_title: "\u63D0\u4EA4\u6570\u636E\u5EFA\u8BAE",
  proposal_submit_target_title: "\u63D0\u6848\u76EE\u6807",
  proposal_submit_target_no_name: "\u672A\u6307\u5B9A\u76EE\u6807",
  proposal_submit_target_id_format: "{{kind}} \xB7 \u76EE\u6807 ID\uFF1A{{id}}",
  proposal_submit_target_id_dash: "{{kind}} \xB7 \u76EE\u6807 ID\uFF1A\u2014",
  proposal_submit_pack_family: "\u6570\u636E\u5305\u65CF",
  proposal_submit_pack_version: "\u6570\u636E\u5305\u7248\u672C",
  proposal_submit_pack_not_ready_title: "\u6570\u636E\u5305\u672A\u5C31\u7EEA",
  proposal_submit_pack_not_ready_desc: "\u5F53\u524D\u6570\u636E\u5305\u4E0D\u652F\u6301\u63D0\u6848\u63D0\u4EA4\uFF08\u7F3A\u5C11\u6570\u636E\u5305\u65CF/\u7248\u672C\u4FE1\u606F\uFF09\u3002\u8BF7\u5347\u7EA7\u5230 schema 4.0 \u6570\u636E\u5305\u3002",
  proposal_submit_field_change_title: "\u5B57\u6BB5\u53D8\u66F4 *",
  proposal_submit_field_change_hint: "\u4ECE\u4E0B\u62C9\u5217\u8868\u9009\u62E9\u8981\u4FEE\u6539\u7684\u5B57\u6BB5\uFF0C\u539F\u503C\u81EA\u52A8\u586B\u5145\uFF0C\u8F93\u5165\u65B0\u503C\u5373\u53EF\u3002",
  proposal_submit_field_header: "\u5B57\u6BB5",
  proposal_submit_old_value_header: "\u539F\u503C",
  proposal_submit_new_value_header: "\u65B0\u503C",
  proposal_submit_add_field: "\u6DFB\u52A0\u5B57\u6BB5",
  proposal_submit_reason_title: "\u63D0\u6848\u7406\u7531 *",
  proposal_submit_reason_placeholder: "\u8BF7\u8BE6\u7EC6\u8BF4\u660E\u4FEE\u6539\u7406\u7531\u2026",
  proposal_submit_source_ref_title: "\u6765\u6E90\u5F15\u7528 *",
  proposal_submit_submit: "\u63D0\u4EA4\u63D0\u6848",
  proposal_submit_submitting: "\u63D0\u4EA4\u4E2D\u2026",
  proposal_submit_select_field: "\u9009\u62E9\u5B57\u6BB5",
  proposal_submit_new_value_placeholder: "\u65B0\u503C",
  proposal_submit_delete_row: "\u5220\u9664\u6B64\u884C",
  proposal_submit_field_type: "\u5C5E\u6027",
  proposal_submit_field_category: "\u5206\u7C7B",
  proposal_submit_field_power: "\u5A01\u529B\u6570\u503C",
  proposal_submit_field_max_hits: "\u8FDE\u51FB\u6B21\u6570",
  proposal_submit_field_priority: "\u5148\u624B\u7B49\u7EA7",
  proposal_submit_field_cost: "\u57FA\u7840\u80FD\u8017",
  proposal_submit_field_transmission: "\u4F20\u52A8\u503C",
  proposal_submit_field_description: "\u6280\u80FD\u63CF\u8FF0",
  proposal_submit_field_defense_damage_reduction: "\u51CF\u4F24\u6BD4\u7387",
  proposal_submit_field_counter_type: "\u5E94\u5BF9\u7C7B\u578B",
  proposal_submit_field_counter_damage_multiplier: "\u5E94\u5BF9\u4F24\u5BB3\u500D\u7387",
  proposal_submit_skill_initial: "\u6280",
  invitation_title: "\u9080\u8BF7\u597D\u53CB",
  invitation_my_code: "\u6211\u7684\u9080\u8BF7\u7801",
  invitation_load_error: "\u4FE1\u606F\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5",
  invitation_no_code_hint: "\u4F60\u8FD8\u6CA1\u6709\u9080\u8BF7\u7801\uFF0C\u70B9\u51FB\u4E0B\u65B9\u6309\u94AE\u751F\u6210\u4E13\u5C5E\u9080\u8BF7\u7801",
  invitation_generate_code: "\u751F\u6210\u6211\u7684\u9080\u8BF7\u7801",
  invitation_copied: "\u5DF2\u590D\u5236",
  invitation_copy_code: "\u590D\u5236\u9080\u8BF7\u7801",
  invitation_share_link: "\u5206\u4EAB\u9080\u8BF7\u94FE\u63A5",
  invitation_share_desc: "\u5C06\u9080\u8BF7\u7801\u5206\u4EAB\u7ED9\u597D\u53CB\uFF0C\u597D\u53CB\u586B\u5199\u540E\u4F60\u4EEC\u5404\u83B7\u5F97 1000 \u6D1B\u5955\u5E01",
  invitation_redeem_title: "\u586B\u5199\u9080\u8BF7\u7801",
  invitation_redeemed: "\u5DF2\u586B\u5199\u9080\u8BF7\u7801",
  invitation_reward_received: "\u5956\u52B1\u5DF2\u53D1\u653E\u5230\u4F60\u7684\u8D26\u6237",
  invitation_current_coins: "\u5F53\u524D\u6D1B\u5955\u5E01\uFF1A{{coins}}",
  invitation_current_coins_value: "\u5F53\u524D\u6D1B\u5955\u5E01\uFF1A{{coins}}",
  invitation_input_placeholder: "\u8BF7\u8F93\u5165\u9080\u8BF7\u7801",
  invitation_submit_redeem: "\u63D0\u4EA4\u5E76\u9886\u53D6 1000 \u6D1B\u5955\u5E01",
  invitation_redeem_once_hint: "\u6BCF\u4F4D\u7528\u6237\u4EC5\u53EF\u586B\u5199\u4E00\u6B21\u9080\u8BF7\u7801\uFF0C\u586B\u5199\u540E\u4E0D\u53EF\u4FEE\u6539",
  invitation_records_title: "\u6211\u7684\u9080\u8BF7\u8BB0\u5F55",
  invitation_records_load_error: "\u8BB0\u5F55\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  invitation_no_records: "\u8FD8\u6CA1\u6709\u4EBA\u4F7F\u7528\u4F60\u7684\u9080\u8BF7\u7801",
  invitation_share_count: "\u5206\u4EAB\u9080\u8BF7\u7801\u7ED9\u597D\u53CB\uFF0C\u9080\u8BF7\u4EBA\u6570\uFF1A{{count}}",
  invitation_total_invited: "\u5171\u9080\u8BF7 {{count}} \u4EBA",
  invitation_total_invited_one: "\u5171\u9080\u8BF7 {{count}} \u4EBA",
  invitation_total_invited_other: "\u5171\u9080\u8BF7 {{count}} \u4EBA",
  invitation_rules_title: "\u6D3B\u52A8\u89C4\u5219",
  invitation_rule_1: "1. \u6BCF\u4F4D\u7528\u6237\u62E5\u6709\u4E00\u4E2A\u4E13\u5C5E\u9080\u8BF7\u7801\uFF0C\u53EF\u65E0\u9650\u6B21\u5206\u4EAB\u3002",
  invitation_rule_2: "2. \u65B0\u7528\u6237\u586B\u5199\u9080\u8BF7\u7801\u540E\uFF0C\u9080\u8BF7\u8005\u4E0E\u88AB\u9080\u8BF7\u8005\u5404\u83B7\u5F97 1000 \u6D1B\u5955\u5E01\u3002",
  invitation_rule_3: "3. \u6BCF\u4F4D\u7528\u6237\u4EC5\u53EF\u586B\u5199\u4E00\u6B21\u9080\u8BF7\u7801\uFF0C\u586B\u5199\u540E\u4E0D\u53EF\u4FEE\u6539\u3002",
  invitation_rule_4: "4. \u4E0D\u80FD\u586B\u5199\u81EA\u5DF1\u7684\u9080\u8BF7\u7801\u3002",
  invitation_share_intent_text: "\u6765\u6D1B\u5955\u5BF9\u6218\u5E73\u53F0\u4E00\u8D77\u73A9\u5427\uFF01\u6211\u7684\u9080\u8BF7\u7801\uFF1A{{code}}",
  loading_failed: "\u52A0\u8F7D\u5931\u8D25",
  load_more: "\u52A0\u8F7D\u66F4\u591A\u2026",
  list_footer_count: "\u5171 {{count}} {{unit}}",
  count_suffix: "\u6761",
  collapse: "\u6536\u8D77",
  expand: "\u5C55\u5F00",
  source_type_lineup: "\u9635\u5BB9",
  source_type_pet_build: "\u7CBE\u7075\u914D\u7F6E",
  source_type_article: "\u6587\u7AE0",
  source_type_comment: "\u8BC4\u8BBA",
  source_type_user: "\u7528\u6237",
  source_type_other: "\u5185\u5BB9",
  msg_center_title: "\u6D88\u606F",
  msg_center_clear_reminders: "\u6E05\u9664\u6D88\u606F\u63D0\u9192",
  msg_center_more: "\u66F4\u591A",
  msg_center_settings: "\u6D88\u606F\u8BBE\u7F6E",
  msg_center_contacts: "\u901A\u8BAF\u5F55",
  msg_center_anti_harass: "\u9632\u9A9A\u6270\u548C\u4E92\u52A8\u4EBA\u7FA4\u8BBE\u7F6E",
  msg_center_reply_mention: "\u56DE\u590D\u4E0E@",
  msg_center_likes_received: "\u6536\u5230\u559C\u6B22",
  msg_center_new_followers: "\u65B0\u589E\u7C89\u4E1D",
  msg_center_clear_confirm_text: "\u786E\u5B9A\u8981\u5C06\u6240\u6709\u6D88\u606F\u6807\u8BB0\u4E3A\u5DF2\u8BFB\u5417\uFF1F",
  msg_center_official: "\u5B98\u65B9\u6D88\u606F",
  msg_center_official_subtitle: "\u7CFB\u7EDF\u901A\u77E5\u4E0E\u5B98\u65B9\u516C\u544A",
  msg_center_private_msg: "\u79C1\u4FE1",
  msg_center_private_msg_subtitle: "\u4E0E\u5176\u4ED6\u73A9\u5BB6\u7684\u4E00\u5BF9\u4E00\u5BF9\u8BDD",
  official_msg_title: "\u5B98\u65B9\u6D88\u606F",
  official_msg_empty: "\u6682\u65E0\u6D88\u606F",
  official_msg_empty_subtitle: "\u7CFB\u7EDF\u901A\u77E5\u4F1A\u5C55\u793A\u5728\u8FD9\u91CC",
  official_msg_count_suffix: "\u6761\u6D88\u606F",
  official_msg_type_announcement: "\u7CFB\u7EDF\u516C\u544A",
  official_msg_type_system: "\u7CFB\u7EDF\u66F4\u65B0",
  official_msg_type_event: "\u6D3B\u52A8\u901A\u77E5",
  official_msg_type_other: "\u653F\u7B56\u53D8\u66F4",
  reply_mention_title: "\u56DE\u590D\u4E0E@",
  reply_mention_notification_settings: "\u6D88\u606F\u63D0\u9192\u8BBE\u7F6E",
  reply_mention_filter_all: "\u5168\u90E8",
  reply_mention_filter_mention: "\u4EC5@\u6211",
  reply_mention_empty: "\u6682\u65E0\u56DE\u590D\u4E0E@",
  reply_mention_unknown_user: "\u672A\u77E5\u7528\u6237",
  likes_received_title: "\u6536\u5230\u559C\u6B22",
  likes_received_notification_settings: "\u6D88\u606F\u63D0\u9192\u8BBE\u7F6E",
  likes_received_empty: "\u6682\u65E0\u559C\u6B22",
  likes_received_count_format: "{{count}}\u4EBA\u559C\u6B22",
  likes_received_count_format_one: "{{count}}\u4EBA\u559C\u6B22",
  likes_received_count_format_other: "{{count}}\u4EBA\u559C\u6B22",
  likes_received_unknown_content: "\u672A\u77E5\u5185\u5BB9",
  contacts_title: "\u901A\u8BAF\u5F55",
  contacts_cancel_search: "\u53D6\u6D88\u641C\u7D22",
  contacts_search_placeholder: "\u641C\u7D22\u7528\u6237\u540D",
  contacts_clear: "\u6E05\u7A7A",
  contacts_followed_at: "\u5173\u6CE8\u4E8E {{date}}",
  contacts_send_message: "\u53D1\u8D77\u79C1\u4FE1",
  contacts_login_title: "\u767B\u5F55\u540E\u67E5\u770B\u901A\u8BAF\u5F55",
  contacts_search_empty: "\u672A\u627E\u5230\u5339\u914D\u7684\u8054\u7CFB\u4EBA",
  contacts_no_following: "\u6682\u65E0\u5173\u6CE8\u7684\u7528\u6237",
  announcement_title: "\u66F4\u65B0\u516C\u544A",
  announcement_unknown_error: "\u672A\u77E5\u9519\u8BEF",
  announcement_empty: "\u6682\u65E0\u66F4\u65B0\u516C\u544A",
  announcement_empty_subtitle: "\u65B0\u7684\u516C\u544A\u5C06\u5728\u53D1\u5E03\u540E\u663E\u793A\u5728\u8FD9\u91CC",
  announcement_footer_count: "\u5171 {{count}} \u6761\u516C\u544A",
  announcement_footer_count_one: "\u5171 {{count}} \u6761\u516C\u544A",
  announcement_footer_count_other: "\u5171 {{count}} \u6761\u516C\u544A",
  announcement_view_detail: "\u67E5\u770B\u8BE6\u60C5",
  announcement_level_important: "\u91CD\u8981",
  announcement_category_system: "\u7CFB\u7EDF",
  announcement_category_update: "\u66F4\u65B0",
  announcement_category_event: "\u6D3B\u52A8",
  announcement_category_maintenance: "\u7EF4\u62A4",
  announcement_expand: "\u5C55\u5F00",
  announcement_collapse: "\u6536\u8D77",
  announcement_load_more: "\u52A0\u8F7D\u66F4\u591A",
  announcement_load_failed: "\u52A0\u8F7D\u5931\u8D25\uFF1A{{message}}",
  share_crop_title: "\u9009\u62E9\u80CC\u666F\u533A\u57DF",
  new_followers_title: "\u65B0\u589E\u7C89\u4E1D",
  new_followers_notification_settings: "\u6D88\u606F\u63D0\u9192\u8BBE\u7F6E",
  new_followers_empty: "\u6682\u65E0\u65B0\u7C89\u4E1D",
  new_followers_mutual: "\u5DF2\u4E92\u7C89",
  new_followers_follow_back: "\u56DE\u5173",
  new_followers_followed: "\u5DF2\u5173\u6CE8",
  new_followers_follow_failed: "\u5173\u6CE8\u5931\u8D25",
  new_followers_unknown_user: "\u672A\u77E5\u7528\u6237",
  comment_title: "\u8BC4\u8BBA\u8BE6\u60C5",
  comment_replying_to: "\u6B63\u5728\u56DE\u590D @{{name}}",
  comment_cancel_reply: "\u53D6\u6D88\u56DE\u590D",
  comment_reply_hint: "\u56DE\u590D @{{name}}\u2026",
  comment_input_hint: "\u5199\u8BC4\u8BBA\u2026",
  comment_send: "\u53D1\u9001",
  bug_report_title: "\u6C47\u62A5 Bug",
  bug_report_description: "\u95EE\u9898\u63CF\u8FF0",
  bug_report_placeholder: "\u8BF7\u63CF\u8FF0\u9047\u5230\u7684\u95EE\u9898\uFF08\u5982\uFF1A\u6280\u80FDXX\u5728...\u60C5\u51B5\u4E0B\u4F24\u5BB3\u8BA1\u7B97\u5F02\u5E38\uFF09",
  bug_report_submitting: "\u63D0\u4EA4\u4E2D\u2026",
  bug_report_submit: "\u63D0\u4EA4",
  bug_report_success: "\u5DF2\u63D0\u4EA4\uFF0C\u4F1A\u5C3D\u5FEB\u5B9A\u4F4D\u95EE\u9898\uFF0C\u611F\u8C22\u60A8\u7684\u53CD\u9988",
  bug_report_failure: "\u63D0\u4EA4\u5931\u8D25",
  follow_list_title: "\u5173\u6CE8\u5217\u8868",
  follow_list_tab_followers: "\u7C89\u4E1D",
  follow_list_tab_following: "\u5173\u6CE8",
  follow_list_empty_followers: "\u6682\u65E0\u7C89\u4E1D",
  follow_list_empty_following: "\u6682\u672A\u5173\u6CE8\u4EFB\u4F55\u4EBA",
  follow_list_load_failed: "\u5217\u8868\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  follow_list_hidden_followers: "\u8BE5\u7528\u6237\u5DF2\u9690\u85CF\u7C89\u4E1D\u5217\u8868",
  follow_list_hidden_following: "\u8BE5\u7528\u6237\u5DF2\u9690\u85CF\u5173\u6CE8\u5217\u8868",
  follow_list_load_more: "\u52A0\u8F7D\u66F4\u591A",
  splash_app_name: "\u6D1B\u5955\u5BF9\u6218\u5E73\u53F0",
  splash_title: "Loy Showdown \xB7 \u6D1B\u5955\u5BF9\u6218\u5E73\u53F0",
  splash_slogan: "\u505A\u6700\u4E13\u4E1A\u7684\u7B2C\u4E09\u65B9\u6D1B\u514B\u738B\u56FDPVP\u5DE5\u5177",
  chat_settings_title: "\u804A\u5929\u8BBE\u7F6E",
  chat_settings_unknown_user: "\u672A\u77E5\u7528\u6237",
  chat_settings_clear_chat: "\u6E05\u7A7A\u804A\u5929\u8BB0\u5F55",
  chat_settings_clear_chat_message: "\u6E05\u7A7A\u540E\u5C06\u4ECE\u4F60\u7684\u5217\u8868\u4E2D\u5220\u9664\u6B64\u4F1A\u8BDD\uFF0C\u5BF9\u65B9\u4E0D\u53D7\u5F71\u54CD\u3002\u786E\u5B9A\u6E05\u7A7A\u5417\uFF1F",
  chat_settings_clear: "\u6E05\u7A7A",
  chat_settings_clear_chat_desc: "\u5220\u9664\u6B64\u4F1A\u8BDD\uFF0C\u5BF9\u65B9\u4E0D\u53D7\u5F71\u54CD",
  chat_settings_block: "\u62C9\u9ED1\u5BF9\u65B9",
  chat_settings_block_desc: "\u62C9\u9ED1\u540E\u4E0D\u518D\u63A5\u6536\u5BF9\u65B9\u6D88\u606F",
  chat_settings_conv_missing: "\u4F1A\u8BDD\u4E0D\u5B58\u5728\u6216\u5DF2\u5220\u9664",
  chat_settings_block_coming_soon: "\u62C9\u9ED1\u529F\u80FD\u5373\u5C06\u4E0A\u7EBF",
  chat_settings_pin: "\u7F6E\u9876\u4F1A\u8BDD",
  chat_settings_pin_desc: "\u7F6E\u9876\u540E\u4F1A\u8BDD\u663E\u793A\u5728\u5217\u8868\u9876\u90E8",
  chat_settings_block_confirm: "\u62C9\u9ED1\u540E\u5C06\u4E0D\u518D\u63A5\u6536\u5BF9\u65B9\u7684\u6D88\u606F\uFF0C\u53EF\u5728\u9632\u9A9A\u6270\u8BBE\u7F6E\u4E2D\u89E3\u9664\u3002\u786E\u5B9A\u62C9\u9ED1\u5417\uFF1F",
  chat_settings_block_ok: "\u62C9\u9ED1",
  chat_settings_block_success: "\u5DF2\u62C9\u9ED1",
  chat_settings_block_failed: "\u62C9\u9ED1\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  conversation_me_prefix_format: "\u6211: {{preview}}",
  conversation_op_failed: "\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  conversation_deleted: "\u4F1A\u8BDD\u5DF2\u5220\u9664",
  conversation_delete_failed: "\u5220\u9664\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  conversation_list_load_failed: "\u4F1A\u8BDD\u52A0\u8F7D\u5931\u8D25",
  conversation_start_failed: "\u53D1\u8D77\u4F1A\u8BDD\u5931\u8D25",
  conversation_title: "\u79C1\u4FE1",
  conversation_cd_back: "\u8FD4\u56DE",
  conversation_cd_new_message: "\u53D1\u8D77\u79C1\u4FE1",
  conversation_start_title: "\u53D1\u8D77\u79C1\u4FE1",
  conversation_peer_id_label: "\u5BF9\u65B9\u8D26\u53F7 ID",
  conversation_peer_id_placeholder: "\u8F93\u5165\u5BF9\u65B9\u7684\u8D26\u53F7 ID",
  conversation_confirm: "\u786E\u5B9A",
  conversation_cancel: "\u53D6\u6D88",
  conversation_unpin: "\u53D6\u6D88\u7F6E\u9876",
  conversation_pin: "\u7F6E\u9876\u4F1A\u8BDD",
  conversation_delete: "\u5220\u9664\u4F1A\u8BDD",
  conversation_delete_message_format: "\u5220\u9664\u540E\u5C06\u4ECE\u4F60\u7684\u5217\u8868\u4E2D\u79FB\u9664\u4E0E\u300C{{name}}\u300D\u7684\u4F1A\u8BDD\uFF0C\u5BF9\u65B9\u4E0D\u53D7\u5F71\u54CD\u3002\u786E\u5B9A\u5220\u9664\u5417\uFF1F",
  conversation_delete_confirm: "\u5220\u9664",
  conversation_empty_title: "\u6682\u65E0\u79C1\u4FE1",
  conversation_empty_hint: "\u70B9\u51FB\u53F3\u4E0A\u89D2\u6309\u94AE\u53D1\u8D77\u79C1\u4FE1",
  conversation_login_title: "\u767B\u5F55\u540E\u5373\u53EF\u4F7F\u7528\u79C1\u4FE1",
  conversation_login_subtitle: "\u4E0E\u5176\u4ED6\u73A9\u5BB6\u4E00\u5BF9\u4E00\u4EA4\u6D41",
  conversation_login_button: "\u53BB\u767B\u5F55",
  conversation_load_more: "\u52A0\u8F7D\u66F4\u591A\u2026",
  conversation_time_just_now: "\u521A\u521A",
  conversation_time_minutes_ago_format: "{{minutes}}\u5206\u949F\u524D",
  conversation_time_yesterday: "\u6628\u5929",
  home_tool_battle_assistant_web: "\u6218\u6597\u52A9\u624B\uFF08\u7F51\u9875\u7248\uFF09",
  home_tool_battle_assistant_web_desc: "\u624B\u52A8\u9009\u62E9\u53CC\u65B9\u9635\u5BB9\uFF0C\u4F53\u9A8C AI \u51FA\u62DB\u5EFA\u8BAE",
  home_tool_battle_assistant_web_subtitle: "2\u4E07\u5C40\u81EA\u5BF9\u5F08\u8BAD\u7EC3\u6A21\u578B\u5DF2\u4E0A\u4F20\u670D\u52A1\u5668\uFF08\u8FED\u4EE3\u8FDB\u5EA61/5\uFF09",
  home_tool_battle_assistant_mobile: "\u6218\u6597\u52A9\u624B\uFF08\u79FB\u52A8\u7AEF\uFF09",
  home_tool_battle_assistant_mobile_desc: "\u4E0B\u8F7D APP",
  home_tool_battle_assistant_mobile_subtitle: "\u652F\u6301\u6D6E\u7A97\u3001\u624B\u52A8/\u81EA\u52A8\u8BC6\u522B\uFF0C\u5BA2\u6237\u7AEF\u6B63\u5728\u5F00\u53D1\u4E2D......",
  home_tool_self_battle: "\u5DE6\u53F3\u4E92\u640F",
  home_tool_self_battle_desc: "\u63A7\u5236\u53CC\u65B9\u6A21\u62DF\u6218\u6597\uFF08\u672C\u5730\u5F15\u64CE\u63A8\u6F14\uFF09",
  home_tool_leaderboard: "\u6392\u884C\u699C",
  home_tool_leaderboard_desc: "\u5339\u914D\u5206\u6392\u884C",
  home_mode_ai_battle: "AI \u5BF9\u6218",
  home_mode_online_match: "\u5728\u7EBF\u5339\u914D",
  home_mode_custom_room: "\u81EA\u5EFA\u623F\u95F4",
  home_mode_doubles66_soon: "66 \u53CC\u6253\uFF08\u656C\u8BF7\u671F\u5F85\uFF09",
  home_mode_label: "\u5BF9\u6218\u6A21\u5F0F",
  home_start_match: "\u5F00\u59CB\u5339\u914D",
  home_current_lineup: "\u5F53\u524D\u51FA\u6218\u9635\u5BB9",
  home_switch_team: "\u6362\u961F",
  home_select_team: "\u9009\u62E9\u51FA\u6218\u961F\u4F0D",
  home_no_team: "\u6682\u65E0\u961F\u4F0D\uFF0C\u8BF7\u5148\u5728\u5C0F\u961F\u9875\u521B\u5EFA\u6EE1\u7F16\u961F\u4F0D",
  home_team_count_format: "{{name}}\uFF08{{count}}/6 \u53EA\uFF09",
  home_team_count_format_one: "{{name}}\uFF08{{count}}/6 \u53EA\uFF09",
  home_team_count_format_other: "{{name}}\uFF08{{count}}/6 \u53EA\uFF09",
  home_subtitle: "\u6D1B\u514B\u738B\u56FD PVP \u5BF9\u6218\u5DE5\u5177\u3002\u5728\u7EBF\u5339\u914D\u3001AI \u5BF9\u6218\u3001\u6570\u636E\u68C0\u7D22\u3001\u9635\u5BB9\u7BA1\u7406\uFF0C\u4E00\u7AD9\u5F0F\u5B8C\u6210\u3002",
  home_engine_note: "\u672C\u5730\u5F15\u64CE\u5373\u65F6\u5F00\u5C40 \xB7 \u6570\u636E\u6BCF\u65E5\u66F4\u65B0",
  home_search_global: "\u641C\u7D22\u7CBE\u7075 / \u6280\u80FD / \u540D\u8BCD",
  home_search_team: "\u641C\u7D22\u961F\u4F0D\uFF08\u542B\u67D0\u53EA\u7CBE\u7075\uFF09",
  home_battle_panel: "\u5728\u7EBF\u5BF9\u6218",
  home_tools_panel: "\u5DE5\u5177\u4E0E\u52A9\u624B",
  home_articles_heading: "\u6587\u7AE0\u4E13\u533A",
  home_articles_view_all: "\u67E5\u770B\u5168\u90E8 \u203A",
  home_articles_empty: "\u8FD8\u6CA1\u6709\u4EBA\u53D1\u5E03\u6587\u7AE0",
  home_article_guide: "\u653B\u7565",
  home_article_column: "\u4E13\u680F",
  home_article_no_summary: "\u6682\u65E0\u6458\u8981",
  home_notice_web_version: "\u7F51\u9875\u7248\u5DF2\u5F00\u653E\u56FE\u9274\u3001\u6280\u80FD\u3001\u514B\u5236\u8868\u7B49\u6838\u5FC3\u529F\u80FD\uFF1B\u60AC\u6D6E\u52A9\u624B\u3001\u622A\u56FE\u8BC6\u522B\u7B49\u539F\u751F\u80FD\u529B\u9700\u4E0B\u8F7D App \u4F7F\u7528\u3002",
  home_native_limit_title: "\u539F\u751F\u80FD\u529B\u9650\u5236",
  home_native_limit_desc: "\u5B9E\u65F6\u5BF9\u5C40\u3001\u60AC\u6D6E\u7A97\u8F85\u52A9\u3001\u622A\u56FE\u8BC6\u522B\u9700\u8981\u539F\u751F\u901A\u9053\u652F\u6301\uFF1B\u7F51\u9875\u7248\u4EC5\u80FD\u5B8C\u6210\u9635\u5BB9\u4E0E\u901F\u5EA6\u7EBF\u5206\u6790\u3002\u8BF7\u4E0B\u8F7D App \u4F7F\u7528\u5B8C\u6574\u529F\u80FD\u3002",
  home_cancel: "\u53D6\u6D88",
  home_download_now: "\u7ACB\u5373\u4E0B\u8F7D",
  party_title: "\u961F\u4F0D",
  profile_not_logged_in: "\u672A\u767B\u5F55",
  profile_role_format: "\u89D2\u8272\uFF1A{{role}}",
  profile_rating_format: "\u8BC4\u5206 {{rating}}",
  profile_not_ranked: "\u672A\u4E0A\u699C",
  profile_email_not_bound: "\u672A\u7ED1\u5B9A",
  profile_night_mode: "\u591C\u95F4\u6A21\u5F0F",
  profile_day_mode: "\u65E5\u95F4\u6A21\u5F0F",
  profile_about_version: "Loy Showdown \xB7 \u6D1B\u5955\u5BF9\u6218\u5E73\u53F0 v0.1.0",
  profile_feedback: "\u53CD\u9988",
  profile_feedback_desc: "\u63D0\u4EA4\u5EFA\u8BAE\u4E0E\u95EE\u9898",
  profile_back_to_home: "\u56DE\u5230\u9996\u9875",
  profile_email_bind_planned: "\u90AE\u7BB1\u7ED1\u5B9A\u529F\u80FD\u89C4\u5212\u4E2D",
  profile_feedback_planned: "\u53CD\u9988\u529F\u80FD\u89C4\u5212\u4E2D",
  settings_updates: "\u66F4\u65B0",
  settings_check_web_update: "\u68C0\u67E5\u5E94\u7528\u66F4\u65B0",
  settings_checking: "\u68C0\u67E5\u4E2D\u2026",
  settings_check_web_desc: "\u624B\u52A8\u68C0\u67E5 Web \u7248\u672C\u66F4\u65B0\uFF08\u7248\u672C\u63A2\u9488\uFF09",
  settings_community_proposals: "\u793E\u533A\u63D0\u6848",
  settings_proposal_center: "\u63D0\u6848\u4E2D\u5FC3",
  settings_proposal_desc_login: "\u63D0\u4EA4\u5EFA\u8BAE / \u6295\u7968 / \u67E5\u770B\u8FDB\u5C55",
  settings_proposal_desc_no_login: "\u767B\u5F55\u540E\u53EF\u6D4F\u89C8\u4E0E\u63D0\u4EA4\u63D0\u6848",
  settings_account_security: "\u8D26\u53F7\u5B89\u5168",
  settings_current_email: "\u5F53\u524D\u90AE\u7BB1\uFF1A{{email}}",
  settings_email_not_set: "\u672A\u8BBE\u5B9A",
  settings_email_bind_hint: "\u7ED1\u5B9A\u90AE\u7BB1\u7528\u4E8E\u627E\u56DE\u5BC6\u7801\uFF1B\u6362\u7ED1\u9700\u65B0\u90AE\u7BB1\u9A8C\u8BC1\u7801\uFF085 \u5206\u949F\u5185\u6709\u6548\u3001\u5355\u6B21\u4F7F\u7528\uFF09\u3002",
  settings_email_placeholder: "\u8F93\u5165\u65B0\u90AE\u7BB1",
  settings_send_code: "\u53D1\u9001\u9A8C\u8BC1\u7801",
  settings_resend_format: "\u91CD\u65B0\u53D1\u9001\uFF08{{seconds}}s\uFF09",
  settings_sending: "\u53D1\u9001\u4E2D\u2026",
  settings_code_placeholder: "6 \u4F4D\u9A8C\u8BC1\u7801",
  settings_bind: "\u7ED1\u5B9A",
  settings_binding: "\u7ED1\u5B9A\u4E2D\u2026",
  settings_email_invalid: "\u8BF7\u8F93\u5165\u6709\u6548\u7684\u90AE\u7BB1",
  settings_code_sent: "\u9A8C\u8BC1\u7801\u5DF2\u53D1\u9001\u81F3\u8BE5\u90AE\u7BB1",
  settings_fill_email_and_code: "\u8BF7\u586B\u5199\u65B0\u90AE\u7BB1\u4E0E\u9A8C\u8BC1\u7801",
  settings_bind_success: "\u90AE\u7BB1\u7ED1\u5B9A\u6210\u529F",
  settings_code_invalid: "\u9A8C\u8BC1\u7801\u65E0\u6548\u6216\u5DF2\u8FC7\u671F",
  settings_email_taken: "\u8BE5\u90AE\u7BB1\u5DF2\u88AB\u5176\u4ED6\u8D26\u53F7\u5360\u7528",
  settings_bind_failed: "\u7ED1\u5B9A\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  settings_email_change_hint: "\u6362\u7ED1\u90AE\u7BB1\u9700\u9A8C\u8BC1\u5F53\u524D\u5BC6\u7801\uFF0C\u5E76\u5411\u65B0\u90AE\u7BB1\u83B7\u53D6\u9A8C\u8BC1\u7801\uFF085 \u5206\u949F\u5185\u6709\u6548\u3001\u5355\u6B21\u4F7F\u7528\uFF09\u3002",
  settings_current_password_placeholder: "\u8F93\u5165\u5F53\u524D\u5BC6\u7801\u9A8C\u8BC1",
  settings_fill_current_password: "\u8BF7\u8F93\u5165\u5F53\u524D\u5BC6\u7801",
  settings_change: "\u6362\u7ED1",
  settings_changing: "\u6362\u7ED1\u4E2D\u2026",
  settings_change_success: "\u90AE\u7BB1\u6362\u7ED1\u6210\u529F",
  settings_change_invalid: "\u5F53\u524D\u5BC6\u7801\u6216\u9A8C\u8BC1\u7801\u9519\u8BEF",
  settings_change_failed: "\u6362\u7ED1\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  settings_email_taken_error: "\u8BE5\u90AE\u7BB1\u5DF2\u88AB\u5176\u4ED6\u8D26\u53F7\u5360\u7528",
  settings_rate_limited: "\u53D1\u9001\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7 60 \u79D2\u540E\u518D\u8BD5",
  settings_daily_limit: "\u4ECA\u65E5\u53D1\u9001\u6B21\u6570\u5DF2\u8FBE\u4E0A\u9650\uFF0C\u8BF7\u660E\u5929\u518D\u8BD5",
  settings_mail_unavailable: "\u90AE\u4EF6\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  settings_invalid_email: "\u90AE\u7BB1\u683C\u5F0F\u4E0D\u6B63\u786E",
  settings_code_send_failed: "\u9A8C\u8BC1\u7801\u53D1\u9001\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  settings_privacy_save_failed: "\u9690\u79C1\u8BBE\u7F6E\u4FDD\u5B58\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  settings_privacy_updated: "\u9690\u79C1\u8BBE\u7F6E\u5DF2\u66F4\u65B0",
  settings_dev_latest: "\u5F00\u53D1\u6A21\u5F0F\uFF1A\u5DF2\u662F\u6700\u65B0\u7248\u672C",
  settings_update_check_failed_connect: "\u68C0\u67E5\u66F4\u65B0\u5931\u8D25\uFF1A\u65E0\u6CD5\u8FDE\u63A5\u7248\u672C\u670D\u52A1",
  settings_new_version_format: "\u53D1\u73B0\u65B0\u7248\u672C {{version}}\uFF0C\u5373\u5C06\u5237\u65B0",
  settings_already_latest_format: "\u5DF2\u662F\u6700\u65B0\u7248\u672C\uFF08{{buildId}}\uFF09",
  settings_update_check_failed: "\u68C0\u67E5\u66F4\u65B0\u5931\u8D25",
  settings_cache_cleared: "\u7F13\u5B58\u5DF2\u6E05\u7406",
  settings_cache_usage_format: "\u7F13\u5B58\u5360\u7528 {{size}}",
  settings_cache_empty: "\u7F13\u5B58\u4E3A\u7A7A",
  settings_cache_unknown: "\u7F13\u5B58\u5927\u5C0F\u672A\u77E5",
  settings_cache_freed_format: "\u5DF2\u6E05\u7406 {{size}} \u7F13\u5B58",
  settings_cache_up_to_date: "\u7F13\u5B58\u5DF2\u662F\u6700\u65B0",
  settings_cache_clean_failed: "\u6E05\u7406\u5931\u8D25\uFF1A{{message}}",
  settings_cleaning: "\u6E05\u7406\u4E2D\u2026",
  settings_clean_cache_desc: "\u6E05\u9664\u672C\u5730\u4E34\u65F6\u6570\u636E\uFF08\u4FDD\u7559\u767B\u5F55\u6001\u4E0E\u4E3B\u9898\uFF09",
  win_settings_theme_current: "\u5F53\u524D\u751F\u6548\uFF1A{{mode}}",
  win_settings_check_update_desc: "\u8FDE\u63A5\u670D\u52A1\u5668\u68C0\u67E5\u7248\u672C\u95E8\u7981\uFF08\u670D\u52A1\u7AEF\u6700\u4F4E\u7248\u672C\u8981\u6C42\uFF09",
  win_settings_check_update_done: "\u5F53\u524D\u7248\u672C {{version}}\uFF0C\u5DF2\u6EE1\u8DB3\u670D\u52A1\u7AEF\u7248\u672C\u8981\u6C42",
  win_settings_check_update_required: "\u5F53\u524D\u7248\u672C {{local}} \u4F4E\u4E8E\u670D\u52A1\u7AEF\u8981\u6C42\u7684\u6700\u4F4E\u7248\u672C {{min}}\uFF0C\u8BF7\u5230\u5B98\u7F51\u4E0B\u8F7D\u65B0\u7248\u672C",
  win_settings_check_update_no_gateway: "\u5C1A\u672A\u914D\u7F6E\u670D\u52A1\u5668\u5730\u5740\uFF0C\u65E0\u6CD5\u68C0\u67E5\u66F4\u65B0",
  win_settings_check_update_failed: "\u7248\u672C\u68C0\u67E5\u5931\u8D25\uFF1A{{message}}",
  win_settings_clean_cache_action: "\u6E05\u7406",
  win_assistant_group: "\u60AC\u6D6E\u6218\u6597\u52A9\u624B",
  win_assistant_process_name: "\u76EE\u6807\u8FDB\u7A0B\u540D",
  win_assistant_process_name_desc: "\u60AC\u6D6E\u52A9\u624B\u622A\u5C4F\u65F6\u6309\u6B64\u8FDB\u7A0B\u540D\u5B9A\u4F4D\u6E38\u620F\u7A97\u53E3",
  win_assistant_process_name_saved: "\u76EE\u6807\u8FDB\u7A0B\u540D\u5DF2\u4FDD\u5B58\uFF1A{{name}}",
  win_assistant_hotkeys: "\u622A\u56FE / \u5F55\u5236\u5FEB\u6377\u952E",
  win_assistant_hotkeys_pending: "\u5F85\u60AC\u6D6E\u7A97\u843D\u5730\u540E\u5F00\u653E",
  settings_feedback_desc: "\u63D0\u4EA4\u95EE\u9898\u4E0E\u5EFA\u8BAE\uFF0C\u53EF\u9644\u622A\u56FE\uFF08\u8BC6\u522B\u529F\u80FD\u5F00\u53D1\u4E2D\uFF09",
  settings_support_thanks: "\u611F\u8C22\u4F60\u7684\u4F7F\u7528\u4E0E\u652F\u6301",
  settings_about_web: "Loy Showdown \xB7 \u6D1B\u5955\u5BF9\u6218\u5E73\u53F0\uFF08Web\uFF09",
  settings_light_mode: "\u65E5\u95F4\u6A21\u5F0F",
  settings_dark_mode: "\u591C\u95F4\u6A21\u5F0F",
  search_clear: "\u6E05\u9664",
  type_name_normal: "\u666E\u901A",
  type_name_grass: "\u8349",
  type_name_fire: "\u706B",
  type_name_water: "\u6C34",
  type_name_light: "\u5149",
  type_name_ground: "\u5730",
  type_name_ice: "\u51B0",
  type_name_dragon: "\u9F99",
  type_name_electric: "\u7535",
  type_name_poison: "\u6BD2",
  type_name_bug: "\u866B",
  type_name_fighting: "\u6B66",
  type_name_flying: "\u7FFC",
  type_name_cute: "\u840C",
  type_name_ghost: "\u5E7D",
  type_name_dark: "\u6076",
  type_name_machine: "\u673A\u68B0",
  type_name_phantom: "\u5E7B",
  pet_list_adjust_hint_multi: "\u5C1D\u8BD5\u8C03\u6574\u641C\u7D22\u5173\u952E\u8BCD\u6216\u7B5B\u9009\u6761\u4EF6\u540E\u91CD\u8BD5",
  pet_list_adjust_hint_single: "\u8BF7\u8C03\u6574\u641C\u7D22\u5173\u952E\u8BCD\u6216\u7B5B\u9009\u6761\u4EF6\u540E\u91CD\u8BD5",
  speed_search_hint: "\u641C\u7D22\u7CBE\u7075\u540D\u79F0...",
  build_search_hint: "\u641C\u7D22\u7CBE\u7075\u540D / \u5F62\u6001 / \u6027\u683C / \u8840\u8109 / \u63CF\u8FF0",
  skill_search_hint: "\u641C\u7D22\u6280\u80FD\u540D\u79F0\u6216\u63CF\u8FF0\uFF0C\u56DE\u8F66\u67E5\u8BE2\u2026",
  battle_detail_title: "\u5BF9\u5C40\u8BE6\u60C5",
  battle_detail_not_found: "\u672A\u627E\u5230\u5BF9\u6218\u8BB0\u5F55",
  battle_detail_deleted_hint: "\u8BE5\u5BF9\u6218\u8BB0\u5F55\u53EF\u80FD\u5DF2\u88AB\u5220\u9664",
  battle_detail_back_to_list: "\u8FD4\u56DE\u5BF9\u5C40\u5217\u8868",
  battle_result_win: "\u80DC\u5229",
  battle_result_draw: "\u5E73\u5C40",
  battle_result_lose: "\u5931\u8D25",
  battle_team_self: "\u6211\u65B9\u961F\u4F0D",
  battle_team_enemy: "\u654C\u65B9\u961F\u4F0D",
  battle_turns_label: "\u56DE\u5408\u6570",
  battle_end_reason_label: "\u7ED3\u675F\u539F\u56E0",
  battle_match_source_label: "\u5BF9\u5C40\u6765\u6E90",
  battle_turn_n: "\u56DE\u5408 {{count}}",
  battle_turn_n_one: "\u56DE\u5408 {{count}}",
  battle_turn_n_other: "\u56DE\u5408 {{count}}",
  battle_no_replay: "\u672C\u5BF9\u5C40\u65E0\u56DE\u5408\u56DE\u653E\u6570\u636E",
  battle_no_replay_hint: "\uFF08\u65E9\u671F\u5BF9\u5C40\u6216\u672C\u5730\u6A21\u62DF\u672A\u843D turns\uFF09",
  battle_end_reason_lives_depleted: "\u751F\u547D\u503C\u8017\u5C3D",
  battle_end_reason_forfeit: "\u6295\u964D",
  battle_end_reason_disconnect_timeout: "\u6389\u7EBF\u8D85\u65F6\u5224\u8D1F",
  battle_end_reason_disconnect: "\u6389\u7EBF\u5224\u8D1F",
  battle_end_reason_all_fainted: "\u5168\u961F\u9635\u4EA1",
  battle_end_reason_max_turns: "\u8FBE\u5230\u6700\u5927\u56DE\u5408\u6570",
  battle_match_type_pvp_ai: "\u5728\u7EBF AI \u5BF9\u6218",
  battle_match_type_pvp_ai_local: "\u672C\u5730 AI \u5BF9\u6218",
  battle_match_type_pvp_human: "\u5728\u7EBF\u5BF9\u6218",
  battle_match_type_assistant_sim: "AI \u52A9\u624B\u5BF9\u6218",
  battle_match_type_manual_record: "\u624B\u52A8\u8BB0\u5F55",
  battle_match_type_local_sim: "\u672C\u5730\u6A21\u62DF",
  pet_detail_tab_profile: "\u8D44\u6599",
  pet_detail_tab_skills: "\u6280\u80FD",
  pet_detail_tab_data: "\u6570\u636E",
  pet_detail_tab_config: "\u914D\u7F6E",
  pet_detail_stat_hp: "\u751F\u547D",
  pet_detail_stat_magic_attack: "\u9B54\u653B",
  pet_detail_stat_magic_defense: "\u9B54\u9632",
  pet_detail_stat_speed: "\u901F\u5EA6",
  pet_detail_stat_defense: "\u7269\u9632",
  pet_detail_stat_attack: "\u7269\u653B",
  pet_detail_feedback: "\u53CD\u9988",
  pet_detail_version_adjust: "\u7248\u672C\u8C03\u6574",
  version_adjust_filtering: "\u4EC5\u663E\u793A\u300C{{name}}\u300D\u7684\u8C03\u6574\u8BB0\u5F55",
  version_adjust_show_all: "\u67E5\u770B\u5168\u90E8",
  version_adjust_load_failed: "\u52A0\u8F7D\u5931\u8D25",
  version_adjust_empty_title: "\u6682\u65E0\u7248\u672C\u8C03\u6574\u8BB0\u5F55",
  version_adjust_empty_subtitle: "\u65B0\u7684\u7CBE\u7075\u5E73\u8861\u6027\u8C03\u6574\u5C06\u5728\u7248\u672C\u66F4\u65B0\u540E\u663E\u793A\u5728\u8FD9\u91CC",
  pet_detail_trait: "\u7279\u6027",
  pet_detail_effectiveness: "\u514B\u5236\u5173\u7CFB",
  pet_detail_pet_compare: "\u7CBE\u7075\u5BF9\u6BD4",
  pet_detail_basic_info: "\u57FA\u672C\u4FE1\u606F",
  pet_detail_height: "\u8EAB\u9AD8",
  pet_detail_weight: "\u4F53\u91CD",
  pet_detail_star_value: "\u661F\u5149\u503C",
  pet_detail_locoins: "\u6D1B\u514B\u8D1D",
  pet_detail_unknown: "\u672A\u77E5",
  pet_detail_ad: "\u5E7F\u544A",
  pet_detail_ad_placeholder: "\u5E7F\u544A\u4F4D\uFF08\u5360\u4F4D\uFF09",
  pet_detail_evolution_chain: "\u8FDB\u5316\u94FE",
  pet_detail_comments: "\u8BC4\u8BBA",
  pet_detail_no_matchup_data: "\u5BF9\u4F4D\u6570\u636E\u5206\u6790\u4E2D\u2026",
  pet_detail_matchup_description: "Check / Counter \u5224\u5B9A\u4F9D\u636E\u8054\u653B\u7406\u8BBA\u3002",
  pet_detail_weakness_count: "\u52A3\u52BF",
  pet_detail_no_predators: "\u6682\u65E0\u514B\u661F",
  pet_detail_advantage_count: "\u4F18\u52BF",
  pet_detail_no_prey: "\u6682\u65E0\u730E\u7269",
  pet_detail_matchup_expand_all: "\u5C55\u5F00\u5168\u90E8\uFF08{{count}}\uFF09",
  pet_detail_matchup_expand_all_one: "\u5C55\u5F00\u5168\u90E8\uFF08{{count}}\uFF09",
  pet_detail_matchup_expand_all_other: "\u5C55\u5F00\u5168\u90E8\uFF08{{count}}\uFF09",
  pet_detail_neutral_count: "\u53E6\u6709 {{count}} \u4E2A\u5747\u52BF\u5BF9\u4F4D\uFF08\u9ED8\u8BA4\u6298\u53E0\uFF09",
  pet_detail_realtime_winrate: "\u5B9E\u6218\u5BF9\u4F4D\u80DC\u7387\uFF08\u771F\u5B9E\u5BF9\u5C40\uFF09",
  pet_detail_login_required: "\u767B\u5F55\u540E\u53EF\u67E5\u770B\u8BE5\u7CBE\u7075\u5728\u771F\u5B9E\u5BF9\u5C40\u4E2D\u7684\u5BF9\u4F4D\u80DC\u7387",
  pet_detail_winrate_loading: "\u5BF9\u4F4D\u80DC\u7387\u52A0\u8F7D\u4E2D\u2026",
  pet_detail_no_winrate_data: "\u6682\u65E0\u8DB3\u591F\u6837\u672C\u7684\u5BF9\u4F4D\u6570\u636E\uFF08\u6837\u672C\u4E0D\u8DB3\u6216\u8BE5\u7CBE\u7075\u672A\u51FA\u73B0\u5728\u5BF9\u5C40\u8BB0\u5F55\u4E2D\uFF09\u3002",
  pet_detail_ideal: "\u7406\u60F3",
  pet_detail_real: "\u5B9E\u6218",
  pet_detail_mode_ideal_desc: "\u7406\u60F3\u6A21\u5F0F\uFF1A\u6EE1\u4E2A\u4F53\u503C + \u6700\u4F18\u6027\u683C\uFF08\u7269\u653B/\u9B54\u653B +20%\uFF09\u3001\u9632\u5B88\u65B9\u6700\u4F18\u62B5\u6297\u6027\u683C\uFF0C60 \u7EA7\uFF0C\u6280\u80FD\u6C60\u4E3A\u57FA\u7840+\u6280\u80FD\u77F3\u653B\u51FB\u6280\u80FD\uFF0C\u4E0D\u542B\u8840\u8109/\u7279\u6027\u4FEE\u6B63\u3002",
  pet_detail_mode_real_desc: "\u5B9E\u6218\u6A21\u5F0F\uFF1A\u6211\u65B9\u7528\u4F60\u5728\u9635\u5BB9\u4E2D\u7684\u8BE5\u7CBE\u7075\u914D\u7F6E\uFF0C\u654C\u65B9\u7528\u670D\u52A1\u7AEF\u5E38\u89C1\u914D\u7F6E\uFF08\u5E7F\u573A\u9635\u5BB9\u805A\u5408\uFF0C\u65E0\u6570\u636E\u65F6\u7528\u901A\u7528\u6A21\u677F\u515C\u5E95\uFF09\uFF0C\u524D 10 \u6761\u5173\u952E\u5BF9\u4F4D\u7531\u5F15\u64CE\u505A 3 \u56DE\u5408\u622A\u65AD\u6A21\u62DF\uFF1B\u672A\u767B\u5F55\u6216\u6570\u636E\u4E0D\u53EF\u7528\u65F6\u56DE\u9000\u7406\u60F3\u53E3\u5F84\u3002",
  pet_detail_real_unavailable: "\u672A\u767B\u5F55\u6216\u670D\u52A1\u7AEF\u6570\u636E\u4E0D\u53EF\u7528\uFF1A\u5B9E\u6218\u53E3\u5F84\u6682\u4E0D\u53EF\u7528\uFF0C\u5F53\u524D\u663E\u793A\u7406\u60F3\u53E3\u5F84\u3002",
  pet_detail_weakness_4x: "\u5F31\u70B9\uFF084x\uFF09",
  pet_detail_weakness_3x: "\u5F31\u70B9\uFF083x\uFF09",
  pet_detail_weakness_2x: "\u5F31\u70B9\uFF082x\uFF09",
  pet_detail_resist_0_5x: "\u62B5\u6297\uFF080.5x\uFF09",
  pet_detail_resist_0_25x: "\u62B5\u6297\uFF080.25x\uFF09",
  pet_detail_immune_0x: "\u65E0\u6548\uFF080x\uFF09",
  pet_detail_no_effectiveness: "\u65E0\u7279\u6B8A\u514B\u5236\u5173\u7CFB",
  pet_detail_effective_bst: "\u6709\u6548\u79CD\u65CF\u503C",
  pet_detail_bst_sum: "\u79CD\u65CF\u503C\u4E4B\u548C",
  pet_detail_pool_all: "\u5168\u90E8",
  pet_detail_pool_base: "\u57FA\u7840\u6280\u80FD",
  pet_detail_pool_stone: "\u6280\u80FD\u77F3\u6280\u80FD",
  pet_detail_pool_blood: "\u8840\u8109\u6280\u80FD",
  pet_detail_no_skill_data: "\u6682\u65E0\u6280\u80FD\u6570\u636E",
  pet_detail_close: "\u5173\u95ED",
  pet_detail_click_detail: "\u518D\u6B21\u70B9\u51FB\u8BE5\u6280\u80FD\u5361\u7247\u67E5\u770B\u5B8C\u6574\u8BE6\u60C5",
  pet_detail_skill_pool: "\u6280\u80FD\u6C60",
  pet_detail_power: "\u5A01\u529B",
  pet_detail_cost: "\u8017\u80FD",
  pet_detail_first_strike: "\u5148\u624B",
  pet_detail_second_strike: "\u540E\u624B",
  pet_detail_leader_chip_label: "\u9996\u9886 \xB7 {{name}}",
  pet_detail_matchup_our_best_skill: "\u6211\u65B9\u6700\u4F73\u6280\u80FD",
  pet_detail_matchup_their_best_skill: "\u5BF9\u65B9\u6700\u4F73\u6280\u80FD",
  pet_detail_matchup_damage: "\u4F24\u5BB3",
  pet_detail_matchup_damage_value: "{{damage}}\uFF08{{percent}}%\uFF09",
  pet_detail_matchup_ko_required: "\u51FB\u6740\u6240\u9700",
  pet_detail_matchup_ko_hits_value: "{{hits}} \u51FB",
  pet_detail_matchup_cannot_kill: "\u65E0\u6CD5\u51FB\u6740",
  pet_detail_matchup_our_speed: "\u6211\u65B9\u901F\u5EA6",
  pet_detail_matchup_their_speed: "\u5BF9\u65B9\u901F\u5EA6",
  pet_detail_matchup_speed_tie: "\u540E\u624B/\u540C\u901F",
  pet_detail_matchup_switch_in_tank: "\u6362\u5165\u5403\u4E00\u51FB\u540E",
  pet_detail_matchup_survive_state: "HP {{hp}}%\uFF08{{state}}\uFF09",
  pet_detail_alive: "\u5B58\u6D3B",
  pet_detail_fainted: "\u9635\u4EA1",
  pet_detail_lineup: "\u9635\u5BB9",
  pet_detail_training: "\u517B\u6210",
  pet_detail_training_todo: "\u517B\u6210\u914D\u7F6E\uFF08\u7528\u6237\u5206\u4EAB / \u5B9E\u6218\u62BD\u53D6\uFF09\u670D\u52A1\u7AEF API \u63A5\u5165\u4E2D [TODO-API]\u3002",
  pet_detail_lineup_todo: "\u5305\u542B\u8BE5\u7CBE\u7075\u7684\u9635\u5BB9\uFF08\u7528\u6237\u5206\u4EAB / \u5B9E\u6218\u5BF9\u5C40\uFF09\u670D\u52A1\u7AEF API \u63A5\u5165\u4E2D [TODO-API]\u3002",
  skill_list_count_format: "\u5171 {{filtered}} / {{total}} \u6280\u80FD",
  skill_list_search_placeholder: "\u641C\u7D22\u6280\u80FD\u540D\u79F0\u6216\u63CF\u8FF0\uFF0C\u56DE\u8F66\u67E5\u8BE2\u2026",
  skill_list_sort_id: "\u7F16\u53F7",
  skill_list_sort_name: "\u540D\u79F0",
  skill_list_sort_power: "\u5A01\u529B",
  skill_list_sort_cost: "\u80FD\u8017",
  skill_list_sort_asc: "\u5347\u5E8F",
  skill_list_sort_desc: "\u964D\u5E8F",
  skill_list_all_types: "\u5168\u90E8\u5C5E\u6027",
  skill_list_all_categories: "\u5168\u90E8\u5206\u7C7B",
  skill_list_no_match: "\u6CA1\u6709\u5339\u914D\u7684\u6280\u80FD",
  skill_list_no_match_hint: "\u8BF7\u8C03\u6574\u641C\u7D22\u5173\u952E\u8BCD\u6216\u7B5B\u9009\u6761\u4EF6\u540E\u91CD\u8BD5",
  skill_list_charge: "\u84C4\u529B",
  skill_list_combo: "\u8FDE\u51FB",
  skill_list_interrupt: "\u6253\u65AD",
  skill_list_energy: "\u80FD\u8017",
  skill_type_short_normal: "\u666E",
  skill_type_short_fire: "\u706B",
  skill_type_short_water: "\u6C34",
  skill_type_short_grass: "\u8349",
  skill_type_short_electric: "\u7535",
  skill_type_short_ice: "\u51B0",
  skill_type_short_fighting: "\u683C",
  skill_type_short_poison: "\u6BD2",
  skill_type_short_ground: "\u5730",
  skill_type_short_flying: "\u98DE",
  skill_type_short_psychic: "\u8D85",
  skill_type_short_bug: "\u866B",
  skill_type_short_rock: "\u5CA9",
  skill_type_short_ghost: "\u5E7D",
  skill_type_short_dragon: "\u9F99",
  skill_type_short_dark: "\u6076",
  skill_type_short_steel: "\u94A2",
  skill_type_short_fairy: "\u5996",
  skill_list_power_short: "\u5A01\u529B",
  skill_detail_cost: "\u8017\u80FD",
  skill_detail_category: "\u5206\u7C7B",
  skill_detail_element: "\u7CFB\u522B",
  skill_detail_power: "\u5A01\u529B",
  skill_detail_effect: "\u6548\u679C",
  skill_detail_defense_effect: "\u9632\u5FA1\u6548\u679C",
  skill_detail_damage_reduction: "\u51CF\u4F24\u7387",
  skill_detail_counter_effect: "\u5E94\u5BF9\u6548\u679C",
  skill_detail_counter_type: "\u5E94\u5BF9\u7C7B\u578B",
  skill_detail_counter_damage: "\u5E94\u5BF9\u4F24\u5BB3\u500D\u7387",
  skill_detail_counter_power_bonus: "\u5E94\u5BF9\u5A01\u529B\u52A0\u6210",
  skill_detail_counter_hit_multi: "\u5E94\u5BF9\u8FDE\u51FB\u500D\u7387",
  skill_detail_counter_hits: "\u5E94\u5BF9\u8FDE\u51FB\u6570",
  skill_detail_learners: "\u5B66\u4E60\u8BE5\u6280\u80FD\u7684\u7CBE\u7075",
  skill_detail_learners_load_failed: "\u5B66\u4E60\u7CBE\u7075\u52A0\u8F7D\u5931\u8D25",
  skill_detail_no_learners: "\u6682\u65E0\u7CBE\u7075\u53EF\u5B66\u4E60\u6B64\u6280\u80FD",
  skill_detail_highest_only: "\u4EC5\u663E\u793A\u6700\u9AD8\u9636",
  skill_detail_not_found: "\u672A\u627E\u5230\u8BE5\u6280\u80FD\u3002",
  skill_detail_back_to_dex: "\u8FD4\u56DE\u6280\u80FD\u56FE\u9274",
  type_chart_title: "\u5C5E\u6027\u514B\u5236\u8868",
  type_chart_subtitle: "18 \u7CFB\u5C5E\u6027\u4E92\u76F8\u514B\u5236\u5173\u7CFB\uFF08\xD72 \u514B\u5236 / \xD7\xBD \u62B5\u6297\uFF09",
  type_chart_analysis: "\u514B\u5236\u5206\u6790",
  type_chart_analysis_hint: "\u9009\u62E9 1~2 \u4E2A\u5C5E\u6027\uFF08\u53EF\u6A21\u62DF\u53CC\u5C5E\u6027\uFF09\uFF0C\u67E5\u770B\u653B\u51FB\u4E0E\u9632\u5B88\u89C6\u89D2\u7684\u514B\u5236\u5173\u7CFB",
  type_chart_attack_view: "\u653B\u51FB\u89C6\u89D2",
  type_chart_defense_view: "\u9632\u5B88\u89C6\u89D2",
  type_chart_mark_attacker: "\u2694\uFE0F \u8FDB\u653B\u65B9",
  type_chart_mark_defender: "\u{1F6E1}\uFE0F \u9632\u5B88\u65B9",
  type_chart_attack_hint: "\u6240\u9009\u5C5E\u6027\u653B\u51FB\u5BF9\u65B9\u65F6\uFF1A\u514B\u5236 \xD72 / \u62B5\u6297 \xD7\xBD",
  type_chart_defense_hint: "\u5BF9\u65B9\u653B\u51FB\u6240\u9009\u5C5E\u6027\u65F6\uFF1A\u514B\u5236 \xD72 / \u62B5\u6297 \xD7\xBD",
  type_chart_attack_title_format: "{{view}}\uFF08{{types}} \u2192 \u76EE\u6807\uFF09",
  type_chart_defense_title_format: "{{view}}\uFF08\u76EE\u6807 \u2192 {{types}}\uFF09",
  type_chart_select_first: "\u8BF7\u5148\u5728\u4E0A\u65B9\u9009\u62E9\u5C5E\u6027",
  type_chart_effective: "\u514B\u5236\uFF08\xD72\uFF09",
  type_chart_resist: "\u62B5\u6297\uFF08\xD7\xBD\uFF09",
  type_chart_attack_effective: "\u514B\u5236 2x",
  type_chart_attack_resisted: "\u88AB\u62B5\u6297 0.5x",
  type_chart_super_3x: "\u88AB\u514B\u5236 3x",
  type_chart_super_2x: "\u88AB\u514B\u5236 2x",
  type_chart_resist_half: "\u62B5\u6297 0.5x",
  type_chart_resist_quarter: "\u62B5\u6297 0.25x",
  type_chart_no_relation: "\u65E0\u514B\u5236\u6216\u62B5\u6297\u5173\u7CFB",
  type_chart_full_table: "\u5B8C\u6574\u514B\u5236\u8868",
  type_chart_full_hint: "\u884C = \u653B\u51FB\u65B9\uFF0C\u5217 = \u9632\u5B88\u65B9\u3002\u70B9\u51FB\u884C\u9996/\u5217\u9996\u6807\u8BB0\uFF08\u53EF\u591A\u9009\uFF09\u3002",
  type_chart_atk_def: "\u653B\uFF3C\u9632",
  type_chart_clear_marks: "\u6E05\u9664\u6807\u8BB0",
  type_chart_export_png: "\u5BFC\u51FA\u56FE\u7247",
  type_chart_export_success: "\u5DF2\u5BFC\u51FA\u514B\u5236\u8868\u56FE\u7247",
  type_chart_export_fail: "\u5BFC\u51FA\u5931\u8D25\uFF1A{{message}}",
  speed_line_title: "\u901F\u5EA6\u7EBF\u6392\u884C",
  speed_line_count_format: "\u5171 {{count}} \u5BB6\u65CF\uFF08\u540C\u901F\u540C\u7EC4\uFF09",
  speed_line_count_format_one: "\u5171 {{count}} \u5BB6\u65CF\uFF08\u540C\u901F\u540C\u7EC4\uFF09",
  speed_line_count_format_other: "\u5171 {{count}} \u5BB6\u65CF\uFF08\u540C\u901F\u540C\u7EC4\uFF09",
  speed_line_search_placeholder: "\u641C\u7D22\u7CBE\u7075\u540D\u79F0...",
  speed_line_all_types: "\u5168\u90E8\u5C5E\u6027",
  speed_line_base_speed: "\u57FA\u7840\u901F\u5EA6",
  speed_line_with_trait: "\u542B\u7279\u6027\u52A0\u6210",
  speed_line_clear_filter: "\u6E05\u9664\u7B5B\u9009",
  speed_line_mark_clear: "\u6E05\u5370\u8BB0\u6807\u8BB0",
  speed_line_chart_aria: "\u901F\u5EA6\u7EBF\u9C7C\u9AA8\u56FE",
  speed_line_mark_clear_hint: "\u591A\u9009\uFF1A\u5168\u90E8 / \u6211\u65B9 / \u654C\u65B9 / \u53CC\u65B9\uFF08\u53EF\u53E0\u52A0\uFF09",
  speed_line_mark_basis_all: "\u5168\u90E8\u5305\u542B\uFF1A{{names}}",
  speed_line_mark_basis: "{{label}}\u5305\u542B\uFF1A{{names}}",
  speed_line_mark_all: "\u5168\u90E8",
  speed_line_no_match: "\u6CA1\u6709\u627E\u5230\u5339\u914D\u7684\u5F62\u6001\uFF0C\u5C1D\u8BD5\u8C03\u6574\u641C\u7D22\u6216\u7B5B\u9009\u6761\u4EF6",
  speed_line_position_marker: "\u5F53\u524D\u914D\u7F6E\u5B9A\u4F4D",
  speed_line_position_marker_hint: "\u6309\u6D6E\u7A97\u6240\u9009\u6027\u683C / \u901F\u5EA6\u4E2A\u4F53\u843D\u4F4D",
  speed_line_tier_format: "\u901F\u5EA6 {{min}}-{{max}} \xB7 {{count}} \u53EA",
  speed_line_tier_format_one: "\u901F\u5EA6 {{min}}-{{max}} \xB7 {{count}} \u53EA",
  speed_line_tier_format_other: "\u901F\u5EA6 {{min}}-{{max}} \xB7 {{count}} \u53EA",
  speed_line_pet_count: "{{count}} \u53EA",
  speed_line_pet_count_one: "{{count}} \u53EA",
  speed_line_pet_count_other: "{{count}} \u53EA",
  speed_line_base: "\u57FA\u7840",
  speed_line_none: "\u4E0D\u9650",
  speed_line_formula_tooltip: "\u516C\u5F0F\u8BF4\u660E",
  speed_line_formula_title: "\u901F\u5EA6\u7EBF\u516C\u5F0F",
  speed_line_formula_nature: "\u6027\u683C\uFF1A\u589E\u76CA\u901F\u5EA6\uFF08+20%\uFF09",
  speed_line_formula_iv: "\u4E2A\u4F53\uFF1A\u901F\u5EA6\u52A0 10\uFF08\u6EE1\u57FA\u7840\u52A0\u70B9\uFF0C\u5185\u90E8\u503C 60\uFF09",
  speed_line_formula_other: "\u5176\u4ED6\u9879\uFF1A\u975E\u901F\u5EA6\u5C5E\u6027\u4E0D\u52A0\u70B9\uFF08IV = 0\uFF09",
  speed_line_formula_heading: "\u516C\u5F0F\uFF1A",
  speed_line_formula_expr: "round(round(1.1\xD7\u901F\u5EA6\u79CD\u65CF\u503C + 60\xD70.55 + 10) \xD7 1.2) + 50",
  speed_line_formula_ranking: "\u6392\u884C\uFF1A\u6309\u901F\u5EA6\u6570\u503C\u964D\u5E8F\uFF0C\u540C\u901F\u5EA6\u5F62\u6001\u5F52\u5165\u540C\u4E00\u5206\u7EC4",
  speed_line_formula_form_strategy: "\u5F62\u6001\u7B56\u7565\uFF1A\u6309\u5F62\u6001\u6392\u884C\uFF08\u542B\u9996\u9886\u5F62\u6001\uFF09\uFF0C\u4E0D\u540C\u5F62\u6001\u901F\u5EA6\u4E0D\u540C\u5219\u5206\u522B\u6392\u5217",
  speed_line_formula_highest_stage: "\u6700\u9AD8\u9636\u7B5B\u9009\uFF1A\u4EC5\u4FDD\u7559\u5404\u7CBE\u7075\u6700\u9AD8\u8FDB\u5316\u9636\u6BB5\u7684\u5F62\u6001\uFF08\u542B\u9996\u9886\u5F62\u6001\uFF09",
  speed_line_formula_binning: "5 \u533A\u95F4\u5206\u7BB1\uFF1A\u6309\u5F62\u6001\u6570\u7B49\u5206 5 \u6BB5\uFF08\u9AD8\u901F/\u4E2D\u9AD8\u901F/\u4E2D\u901F/\u4E2D\u4F4E\u901F/\u4F4E\u901F\uFF09\uFF0C\u540C\u901F\u5EA6\u4E0D\u62C6\u5206",
  speed_line_formula_view_mode: "\u67E5\u770B\u6A21\u5F0F\uFF1A\u57FA\u7840\u901F\u5EA6 / \u542B\u7279\u6027\u52A0\u6210\uFF08\u5C55\u793A\u7279\u6027\u901F\u5EA6\u52A0\u6210\u6700\u5927\u7406\u8BBA\u503C\uFF09",
  speed_line_formula_ok: "\u77E5\u9053\u4E86",
  speed_compare_title: "\u901F\u5EA6\u5BF9\u6BD4",
  speed_compare_position_title: "\u901F\u5EA6\u5B9A\u4F4D",
  speed_compare_open: "\u548C\u5355\u7CBE\u7075\u5BF9\u6BD4",
  speed_compare_close: "\u5173\u95ED",
  speed_compare_nature_label: "\u6027\u683C",
  speed_compare_iv_label: "\u901F\u5EA6\u4E2A\u4F53",
  speed_compare_full_speed: "\u6EE1\u901F",
  speed_compare_configured_speed: "\u5F53\u524D\u914D\u7F6E\u901F\u5EA6",
  speed_compare_simulated_speed: "\u63A8\u6F14\u901F\u5EA6",
  speed_compare_bonus_label: "\u901F\u5EA6\u52A0\u6210",
  speed_compare_bonus_flat: "\u56FA\u5B9A\u503C",
  speed_compare_bonus_percent: "\u767E\u5206\u6BD4",
  speed_compare_bonus_decrease: "{{label}}\u51CF\u5C11 {{step}}",
  speed_compare_bonus_increase: "{{label}}\u589E\u52A0 {{step}}",
  speed_compare_bonus_invalid: "\u8BF7\u8F93\u5165 {{min}} ~ {{max}} \u7684\u6574\u6570",
  speed_compare_rank_format: "\u6EE1\u901F\u7EBF\u540D\u6B21\uFF1A\u7B2C {{rank}} \u540D / \u5171 {{total}} \u53EA",
  speed_compare_top_percent_format: "\u524D {{percent}}%",
  speed_compare_side_a: "\u7CBE\u7075 A",
  speed_compare_side_b: "\u7CBE\u7075 B",
  speed_compare_search_placeholder: "\u641C\u7D22\u7CBE\u7075\u540D\u79F0",
  speed_compare_pick_hint: "\u8F93\u5165\u7CBE\u7075\u540D\u79F0\u5F00\u59CB\u641C\u7D22",
  speed_compare_no_result: "\u672A\u627E\u5230\u5339\u914D\u7CBE\u7075",
  speed_compare_pick_both: "\u4E24\u4FA7\u90FD\u9009\u5B9A\u7CBE\u7075\u540E\u663E\u793A\u5BF9\u6BD4\u7ED3\u679C",
  speed_compare_reselect: "\u91CD\u65B0\u9009\u62E9",
  speed_compare_tie: "\u540C\u901F",
  speed_compare_verdict: "{{name}} \u66F4\u5FEB",
  speed_compare_diff_format: "\u901F\u5EA6\u5DEE {{diff}}",
  calculator_title: "\u4F24\u5BB3\u8BA1\u7B97\u5668",
  calculator_level_format: "\u7B49\u7EA7 {{level}} \xB7 \u672C\u7CFB\u52A0\u6210 {{sameType}}",
  calculator_stat_hp: "\u751F\u547D",
  calculator_stat_attack: "\u7269\u653B",
  calculator_stat_magic_attack: "\u9B54\u653B",
  calculator_stat_defense: "\u7269\u9632",
  calculator_stat_magic_defense: "\u9B54\u9632",
  calculator_stat_speed: "\u901F\u5EA6",
  calculator_form: "\u5F62\u6001",
  calculator_nature: "\u6027\u683C",
  calculator_no_nature: "\u65E0\u4FEE\u6B63",
  calculator_iv: "\u4E2A\u4F53\u503C\uFF08\u5DF2\u9009 {{selected}} / {{max}}\uFF09",
  calculator_iv_hint: "\u70B9\u51FB\u9009\u62E9\u6570\u503C\uFF0C\u5DF2\u9009\u9879\u518D\u70B9\u51FB\u53EF\u53D6\u6D88\u3002\u6700\u591A\u540C\u65F6\u9009 3 \u9879\u3002",
  calculator_iv_max_reached: "\u4E2A\u4F53\u503C\u6700\u591A\u53EA\u80FD\u540C\u65F6\u9009\u4E2D 3 \u9879",
  calculator_bloodline: "\u8840\u8109",
  calculator_no_bloodline: "\u65E0\u8840\u8109",
  calculator_bloodline_leader: "\u9996\u9886\u8840\u8109",
  calculator_skills_slot: "\u6280\u80FD\uFF084 \u69FD\uFF09",
  calculator_my_side: "\u6211\u65B9",
  calculator_enemy_side: "\u654C\u65B9",
  calculator_my_damage_title: "\u6211\u65B9\u6280\u80FD\u4F24\u5BB3\uFF08\u6253\u654C\u65B9 {{name}}\uFF09",
  calculator_my_damage_hint: "\u8BF7\u4E3A\u53C2\u4E0E\u8BA1\u7B97\u7684\u7CBE\u7075\u914D\u7F6E\u6280\u80FD\uFF08\u70B9\u51FB\u6280\u80FD\u69FD\u9009\u62E9\uFF09",
  calculator_my_damage_no_target: "\u8BF7\u5728\u654C\u65B9\u9009\u62E9\u76EE\u6807\u7CBE\u7075\u540E\u67E5\u770B\u6211\u65B9\u4F24\u5BB3",
  calculator_enemy_damage_title: "\u654C\u65B9\u6280\u80FD\u4F24\u5BB3\uFF08\u6253\u6211\u653E {{name}}\uFF09",
  calculator_enemy_damage_hint: "\u8BF7\u4E3A\u654C\u65B9\u7CBE\u7075\u914D\u7F6E\u6280\u80FD\uFF08\u70B9\u51FB\u6280\u80FD\u69FD\u9009\u62E9\uFF09",
  calculator_enemy_damage_no_target: "\u8BF7\u5728\u6211\u65B9\u9009\u62E9\u76EE\u6807\u7CBE\u7075\u540E\u67E5\u770B\u654C\u65B9\u4F24\u5BB3",
  calculator_secondary_damage: "\u4E8C\u6B21\u4F24\u5BB3\uFF08\u5370\u8BB0\u5F15\u7206\uFF09",
  calculator_my_mark_explode: "\u6211\u65B9\u8EAB\u4E0A\u5370\u8BB0\u88AB\u5F15\u7206",
  calculator_enemy_mark_explode: "\u654C\u65B9\u8EAB\u4E0A\u5370\u8BB0\u88AB\u5F15\u7206",
  calculator_status_edit: "\u53CC\u65B9\u72B6\u6001\u7F16\u8F91",
  calculator_phys_atk_change: "\u7269\u653B\u589E\u51CF%",
  calculator_mag_atk_change: "\u9B54\u653B\u589E\u51CF%",
  calculator_phys_def_change: "\u7269\u9632\u589E\u51CF%",
  calculator_mag_def_change: "\u9B54\u9632\u589E\u51CF%",
  calculator_speed_change: "\u901F\u5EA6\u589E\u51CF\uFF08\u7EDD\u5BF9\u503C\uFF09",
  calculator_starfall_stacks: "\u661F\u9668\u5370\u8BB0\u5C42\u6570",
  calculator_search_pet: "\u641C\u7D22\u7CBE\u7075\u540D\u79F0\u2026",
  calculator_select_skill: "\u9009\u62E9\u6280\u80FD",
  calculator_no_skills_in_category: "\u8BE5\u5206\u7C7B\u4E0B\u6CA1\u6709\u53EF\u5B66\u4E60\u7684\u6280\u80FD",
  calculator_from_lineup: "\u4ECE\u9635\u5BB9\u5BFC\u5165",
  calculator_save_to_team: "\u4FDD\u5B58\u6211\u65B9\u5230\u961F\u4F0D",
  calculator_enter_battle: "\u8FDB\u5165\u5BF9\u6218",
  calculator_import_title: "\u4ECE\u9635\u5BB9\u5BFC\u5165",
  calculator_no_teams: "\u6682\u65E0\u961F\u4F0D\uFF0C\u8BF7\u5148\u5728\u5C0F\u961F\u9875\u521B\u5EFA\u961F\u4F0D",
  calculator_team_slot_format: "\u51FA\u52E4 {{count}}/6 \u53EA\uFF08\u7A7A\u69FD\u4FDD\u6301\u6E05\u7A7A\uFF09",
  calculator_team_slot_format_one: "\u51FA\u52E4 {{count}}/6 \u53EA\uFF08\u7A7A\u69FD\u4FDD\u6301\u6E05\u7A7A\uFF09",
  calculator_team_slot_format_other: "\u51FA\u52E4 {{count}}/6 \u53EA\uFF08\u7A7A\u69FD\u4FDD\u6301\u6E05\u7A7A\uFF09",
  calculator_use_existing_build: "\u4F7F\u7528\u5DF2\u6709\u914D\u7F6E",
  calculator_back: "\u8FD4\u56DE",
  calculator_build_pick_title: "\u9009\u62E9\u5DF2\u6709\u7CBE\u7075\u914D\u7F6E",
  calculator_build_pick_subtitle: "\u4ECE\u5DF2\u4FDD\u5B58\u7684\u7CBE\u7075\u914D\u7F6E\u4E2D\u52A0\u8F7D\u5B8C\u6574\u517B\u6210\u65B9\u6848",
  calculator_build_search_hint: "\u641C\u7D22\u7CBE\u7075\u540D / \u5F62\u6001\u540D / \u914D\u7F6E\u540D",
  calculator_build_count: "\u5171 {{count}} \u4E2A\u914D\u7F6E",
  calculator_build_count_one: "\u5171 {{count}} \u4E2A\u914D\u7F6E",
  calculator_build_count_other: "\u5171 {{count}} \u4E2A\u914D\u7F6E",
  calculator_build_empty: "\u6CA1\u6709\u5339\u914D\u7684\u914D\u7F6E\uFF0C\u8BF7\u5148\u5728\u7CBE\u7075\u914D\u7F6E\u9875\u9762\u4FDD\u5B58",
  calculator_no_saved_builds: "\u6682\u65E0\u5DF2\u4FDD\u5B58\u7684\u7CBE\u7075\u914D\u7F6E",
  calculator_build_default_form: "\u9ED8\u8BA4\u5F62\u6001",
  calculator_build_skill_count: "{{count}}/4 \u6280\u80FD",
  calculator_build_skill_count_one: "{{count}}/4 \u6280\u80FD",
  calculator_build_skill_count_other: "{{count}}/4 \u6280\u80FD",
  calculator_build_pet_missing: "\u8BE5\u914D\u7F6E\u5BF9\u5E94\u7684\u7CBE\u7075\u4E0D\u5728\u5F53\u524D\u56FE\u9274\u4E2D",
  calculator_need_both_sides: "\u8BF7\u5148\u5728\u53CC\u65B9\u5404\u6DFB\u52A0\u81F3\u5C11\u4E00\u53EA\u7CBE\u7075",
  calculator_save_no_pet: "\u8BF7\u5148\u5728\u6211\u65B9\u6DFB\u52A0\u7CBE\u7075",
  calculator_team_name: "\u8BA1\u7B97\u5668\u961F\u4F0D",
  calculator_save_team_dialog_title: "\u4FDD\u5B58\u6211\u65B9\u5230\u961F\u4F0D",
  calculator_save_team_name_label: "\u961F\u4F0D\u540D\u79F0",
  calculator_save_team_default_name: "\u4F24\u5BB3\u8BA1\u7B97\u5668\u914D\u7F6E {{month}}-{{day}} {{time}}",
  calculator_save_team_confirm: "\u4FDD\u5B58",
  calculator_starfall_zero: "\u661F\u9668 {{stacks}} \u5C42 \xB7 \u65E0\u5370\u8BB0\uFF08\u5C42\u6570\u4E3A 0 \u4E0D\u89E6\u53D1\u5F15\u7206\uFF09",
  calculator_starfall_explode: "\u5F15\u7206",
  calculator_starfall_damage: "\u5E7B\u7CFB\u4F24\u5BB3",
  calculator_starfall_detail: "\u5370\u8BB0\u5A01\u529B {{power}} \xB7 \u653B\u9632\u4FEE\u6B63 {{modifier}}",
  calculator_no_target_explode: "\u672A\u9009\u4E2D\u53CC\u65B9\u7CBE\u7075\uFF0C\u65E0\u6CD5\u8BA1\u7B97\u5F15\u7206",
  compare_title: "\u7CBE\u7075\u5BF9\u6BD4",
  compare_empty: "\u8BF7\u6DFB\u52A0\u7CBE\u7075\u8FDB\u884C\u5BF9\u6BD4",
  compare_add_link: "\u6DFB\u52A0\u7CBE\u7075 \u2192",
  compare_add: "+ \u6DFB\u52A0\u7CBE\u7075",
  compare_clear: "\u6E05\u7A7A\u5217\u8868",
  compare_switch_types: "\u5C5E\u6027",
  compare_switch_stats: "\u79CD\u65CF\u503C",
  compare_switch_trait: "\u7279\u6027",
  compare_switch_skills: "\u6280\u80FD\u6C60",
  compare_col_pet: "\u7CBE\u7075",
  compare_remove: "\u79FB\u9664",
  compare_height: "\u8EAB\u9AD8",
  compare_weight: "\u4F53\u91CD",
  compare_total: "\u603B\u548C",
  compare_skill_count: "\u6280\u80FD\u6570",
  compare_select_title: "\u9009\u62E9\u7CBE\u7075",
  compare_select_loading: "\u52A0\u8F7D\u4E2D\u2026",
  compare_select_load_failed: "\u52A0\u8F7D\u5931\u8D25",
  compare_select_retry: "\u91CD\u8BD5",
  compare_search_placeholder: "\u641C\u7D22\u7CBE\u7075",
  compare_confirm_format: "\u786E\u8BA4\u9009\u62E9 ({{count}})",
  compare_confirm_format_one: "\u786E\u8BA4\u9009\u62E9 ({{count}})",
  compare_confirm_format_other: "\u786E\u8BA4\u9009\u62E9 ({{count}})",
  compare_clear_selection: "\u6E05\u7A7A\u9009\u62E9",
  compare_no_match: "\u672A\u627E\u5230\u5339\u914D\u7CBE\u7075",
  compare_stat_hp: "\u751F\u547D",
  compare_stat_attack: "\u7269\u653B",
  compare_stat_magic_attack: "\u9B54\u653B",
  compare_stat_defense: "\u7269\u9632",
  compare_stat_magic_defense: "\u9B54\u9632",
  compare_stat_speed: "\u901F\u5EA6",
  compare_switch_only_essential: "\u4EC5\u5C55\u793A\u79CD\u65CF\u3001\u7279\u6027\u3001\u6280\u80FD",
  compare_switch_hide_same: "\u9690\u85CF\u76F8\u540C\u5C5E\u6027",
  compare_no_trait: "\u65E0\u7279\u6027",
  compare_unknown: "\u672A\u77E5",
  compare_skill_group_base: "\u57FA\u7840\u6280\u80FD",
  compare_skill_group_stone: "\u6280\u80FD\u77F3",
  compare_skill_group_bloodline: "\u8840\u8109\u6280\u80FD",
  compare_skill_count_n: "{{count}} \u4E2A",
  compare_skill_count_n_one: "{{count}} \u4E2A",
  compare_skill_count_n_other: "{{count}} \u4E2A",
  pet_detail_not_found: "\u672A\u627E\u5230\u8BE5\u7CBE\u7075\u3002",
  calculator_bloodline_type_suffix: "\u7CFB\u8840\u8109",
  calculator_bloodline_switched: "\u5DF2\u81EA\u52A8\u5207\u6362\u4E3A{{type}}\u8840\u8109",
  calculator_base_skill: "\u57FA\u7840",
  calculator_stone_skill: "\u6280\u80FD\u77F3",
  calculator_blood_skill: "\u8840\u8109",
  battle_initializing: "\u5BF9\u5C40\u521D\u59CB\u5316\u4E2D\u2026",
  battle_engine_not_ready: "\u6218\u6597\u5F15\u64CE\u672A\u5C31\u7EEA\uFF0C\u6682\u65E0\u6CD5\u63A8\u6F14\u3002",
  battle_init_failed_with_error: "\u5BF9\u5C40\u521D\u59CB\u5316\u5931\u8D25\uFF1A{{error}}",
  import_failed: "\u5BFC\u5165\u5931\u8D25",
  export_failed: "\u5BFC\u51FA\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  self_battle_team1: "\u961F\u4F0D1",
  self_battle_team2: "\u961F\u4F0D2",
  self_battle_assistant_snapshot_missing: "\u6218\u6597\u52A9\u624B\u5FEB\u7167\u7F3A\u5931\uFF0C\u8BF7\u56DE\u5230\u6218\u6597\u52A9\u624B\u91CD\u65B0\u5F00\u59CB\u5BF9\u5C40",
  self_battle_turn_execute_failed: "\u56DE\u5408\u6267\u884C\u5931\u8D25",
  self_battle_switch_resolve_failed: "\u6362\u4EBA\u6062\u590D\u5931\u8D25",
  self_battle_export_success: "\u5DF2\u5BFC\u51FA\u8C03\u8BD5\u4FE1\u606F\u5230\u526A\u8D34\u677F",
  self_battle_select_team1: "\u9009\u62E9\u961F\u4F0D1\u9635\u5BB9",
  self_battle_select_team2: "\u9009\u62E9\u961F\u4F0D2\u9635\u5BB9",
  self_battle_select_switch_pet: "\u9009\u62E9\u66FF\u6362\u7CBE\u7075",
  self_battle_left_battlefield: "\u8131\u79BB\u6218\u573A",
  self_battle_please_select_switch: "\u8BF7\u9009\u62E9\u66FF\u6362\u7CBE\u7075",
  self_battle_reselect_skill: "\u91CD\u65B0\u9009\u62E9\u6280\u80FD",
  self_battle_leader_extra_skill: "\u9996\u9886\u5316\u83B7\u5F97\u989D\u5916\u6280\u80FD\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u672C\u56DE\u5408\u8981\u4F7F\u7528\u7684\u6280\u80FD",
  self_battle_skill_data_missing: "\u6280\u80FD\u6570\u636E\u7F3A\u5931",
  self_battle_new_skill: "\u65B0\u6280\u80FD",
  local_ai_battle_title: "AI \u5BF9\u6218",
  local_ai_battle_engine_load_failed: "\u6218\u6597\u5F15\u64CE\uFF08WASM\uFF09\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5",
  local_ai_battle_no_engine: "\u6218\u6597\u5F15\u64CE\u672A\u5C31\u7EEA\uFF0C\u6682\u65E0\u6CD5\u5F00\u59CB\u5BF9\u5C40\u3002",
  local_ai_battle_turn_grade: "{{turn}} \u56DE\u5408 \xB7 \u6863\u4F4D {{grade}}",
  local_ai_battle_ai_opponent: "AI\u5BF9\u624B",
  local_ai_battle_energy: "\u80FD\u91CF {{current}}/{{max}}",
  local_ai_battle_battlefield_roster: "\u573A\u4E0A\u9635\u5BB9",
  local_ai_battle_action_panel: "\u6211\u65B9\u64CD\u4F5C\uFF08{{name}}\uFF09",
  local_ai_battle_resonance_armed: "\u5171\u9E23\u9B54\u6CD5\u5DF2\u5F85\u53D1\uFF1A{{name}}\uFF08\u63D0\u4EA4\u6280\u80FD/\u6362\u4EBA\u65F6\u751F\u6548\uFF09\xB7 \u70B9\u51FB\u53D6\u6D88",
  local_ai_battle_resonance_default: "\u5171\u9E23",
  local_ai_battle_ai_analyzing: "\u5206\u6790\u4E2D\u2026",
  local_ai_battle_ai_suggestion: "AI \u5EFA\u8BAE",
  local_ai_battle_resonance_ready: "\u5171\u9E23\u9B54\u6CD5\uFF08\u5F85\u53D1\uFF09",
  local_ai_battle_resonance_unavailable: "\u5171\u9E23\u9B54\u6CD5\uFF08\u4E0D\u53EF\u7528\uFF09",
  local_ai_battle_execute_switch: "\u6267\u884C\u6362\u4EBA",
  local_ai_battle_end_turn: "\u7ED3\u675F\u56DE\u5408",
  local_ai_battle_backpack_title: "\u5171\u9E23\u9B54\u6CD5\uFF08\u80CC\u5305\uFF09",
  local_ai_battle_resonance_exhausted: "\u5171\u9E23\u9B54\u6CD5\u5DF2\u8017\u5C3D",
  local_ai_battle_resonance_cooldown: "\u51B7\u5374\u4E2D {{turns}} \u56DE\u5408",
  local_ai_battle_resonance_select_hint: "\u9009\u62E9\u5171\u9E23\u9B54\u6CD5\uFF0C\u63D0\u4EA4\u64CD\u4F5C\u65F6\u751F\u6548",
  local_ai_battle_battle_result: "\u5BF9\u6218\u80DC\u5229",
  local_ai_battle_battle_defeat: "\u5BF9\u6218\u5931\u8D25",
  local_ai_battle_total_turns: "\u672C\u5C40\u5171 {{turns}} \u56DE\u5408",
  local_ai_battle_alive_stats: "\u5B58\u6D3B\u7EDF\u8BA1\uFF1A\u6211\u65B9 {{my}}/{{myTotal}} \xB7 \u5BF9\u624B {{enemy}}/{{enemyTotal}}",
  local_ai_battle_battle_finished: "\u5BF9\u5C40\u5DF2\u7ED3\u675F",
  local_ai_battle_ai_improves: "AI \u5BF9\u624B\u7684\u6C34\u5E73\u4F1A\u968F\u4F60\u7684\u5BF9\u5C40\u9010\u6E10\u63D0\u5347\u3002",
  local_ai_battle_opponent_label: "AI \u5BF9\u624B\uFF08\u751F\u547D\u683C {{lives}}\uFF09",
  local_ai_battle_no_opponent_pet: "\u5BF9\u65B9\u5DF2\u65E0\u51FA\u6218\u7CBE\u7075",
  local_ai_battle_player_label: "\u6211\u65B9\uFF08\u751F\u547D\u683C {{lives}}\uFF09",
  local_ai_battle_no_player_pet: "\u6211\u65B9\u5DF2\u65E0\u51FA\u6218\u7CBE\u7075",
  local_ai_battle_power_fmt: "\u5A01\u529B{{power}}\xB7{{category}}\xB7\u8017\u80FD{{cost}}",
  local_ai_battle_no_skill_data: "\u6682\u65E0\u6280\u80FD\u6570\u636E",
  matchmaking_title: "AI \u5BF9\u6218",
  matchmaking_no_team: "\u6682\u65E0\u53EF\u7528\u961F\u4F0D\uFF0C\u8BF7\u5148\u5728\u5C0F\u961F\u9875\u521B\u5EFA\u961F\u4F0D",
  matchmaking_failed: "\u5339\u914D\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  matchmaking_status: "\u6B63\u5728\u5339\u914D AI \u5BF9\u624B...",
  matchmaking_elapsed: "\u5DF2\u7B49\u5F85 {{seconds}} \u79D2",
  matchmaking_cancel: "\u53D6\u6D88\u5339\u914D",
  matchmaking_error_status_format: "\u5339\u914D\u5F02\u5E38: {{status}}",
  matchmaking_hint: "AI \u5BF9\u6218\u6A21\u5F0F\uFF1A\u6B63\u5728\u4E3A\u4F60\u5339\u914D AI \u5BF9\u624B\u3002",
  ai_perm_need_login: "AI \u5BF9\u6218\u9700\u8981\u767B\u5F55\u8D26\u53F7\u540E\u624D\u80FD\u4F7F\u7528",
  ai_perm_session_expired: "\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55",
  ai_perm_denied: "\u6682\u672A\u83B7\u5F97 AI \u5BF9\u6218\u8D44\u683C",
  ai_perm_check_failed: "AI \u5BF9\u6218\u6743\u9650\u6821\u9A8C\u5931\u8D25\uFF08{{status}}\uFF09",
  ai_perm_network: "\u7F51\u7EDC\u5F02\u5E38\uFF0C\u65E0\u6CD5\u6821\u9A8C AI \u5BF9\u6218\u6743\u9650",
  online_match_title: "\u5728\u7EBF\u5BF9\u6218",
  online_match_select_team: "\u9009\u62E9\u51FA\u6218\u961F\u4F0D",
  online_match_no_team: "\u6682\u65E0\u961F\u4F0D\uFF0C\u8BF7\u5148\u5230\u300C\u5C0F\u961F\u300D\u9875\u521B\u5EFA\u961F\u4F0D",
  online_match_start: "\u5F00\u59CB\u5339\u914D",
  online_match_match_real: "\u5339\u914D\u771F\u5B9E\u73A9\u5BB6\uFF0C\u670D\u52A1\u7AEF\u6743\u5A01\u7ED3\u7B97",
  online_match_matching_real: "\u6B63\u5728\u5339\u914D\u771F\u5B9E\u73A9\u5BB6...",
  online_match_cancel: "\u53D6\u6D88\u5339\u914D",
  online_match_elapsed: "\u5DF2\u7B49\u5F85 {{seconds}} \u79D2",
  online_match_hint: "\u5BF9\u5C40\u7531\u670D\u52A1\u7AEF\u6743\u5A01\u7ED3\u7B97\uFF0C\u53CC\u65B9\u5B9E\u65F6\u540C\u6B65\u3002",
  online_match_ai_fallback: "\u6682\u672A\u5339\u914D\u5230\u771F\u4EBA\u5BF9\u624B\uFF0C\u53EF\u524D\u5F80\u300CAI \u5BF9\u6218\u300D\u4F53\u9A8C",
  online_match_timeout: "\u5339\u914D\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5",
  online_match_queue_error: "\u5165\u961F\u5F02\u5E38: {{status}}",
  online_match_failed: "\u5339\u914D\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  online_match_failed_short: "\u5339\u914D\u5931\u8D25",
  online_match_player_label: "\u73A9\u5BB6\uFF1A{{name}}",
  online_match_select_team_first: "\u8BF7\u5148\u9009\u62E9\u51FA\u6218\u961F\u4F0D",
  online_match_no_usable_pet: "\u961F\u4F0D\u65E0\u53EF\u7528\u7CBE\u7075\uFF0C\u8BF7\u5148\u5728\u5C0F\u961F\u9875\u914D\u7F6E\u7CBE\u7075",
  online_match_team_pet_count: "{{count}} \u53EA\u7CBE\u7075",
  online_match_team_pet_count_one: "{{count}} \u53EA\u7CBE\u7075",
  online_match_team_pet_count_other: "{{count}} \u53EA\u7CBE\u7075",
  online_match_retry: "\u91CD\u8BD5",
  online_match_back_home: "\u8FD4\u56DE\u9996\u9875",
  online_match_starter_confirm_hint: "\u5339\u914D\u6210\u529F\u540E\uFF0C\u8BF7\u5728 {{seconds}} \u79D2\u5185\u786E\u8BA4\u9996\u53D1\u7CBE\u7075",
  online_battle_not_found: "\u672A\u627E\u5230\u5BF9\u5C40\u4FE1\u606F\uFF0C\u8BF7\u5148\u8FDB\u884C\u5339\u914D\u3002",
  online_battle_go_match: "\u53BB\u5339\u914D",
  online_battle_match_cancelled: "\u5BF9\u5C40\u53D6\u6D88",
  online_battle_draw: "\u5E73\u5C40",
  online_battle_trait_label: "\u7279\u6027 {{name}}",
  online_battle_leader_trait_label: "\u9996\u9886\u7279\u6027 {{name}}",
  online_battle_pet_fainted: "\uFF08\u9635\u4EA1\uFF09",
  online_battle_lives_text: "\u5B58\u6D3B \u6211\u65B9 {{my}}/{{myTotal}} \xB7 \u5BF9\u624B {{opp}}/{{oppTotal}}",
  online_battle_victory: "\u80DC\u5229\uFF01",
  online_battle_defeat: "\u6218\u8D25",
  online_battle_end_stat_turns: "\u603B\u56DE\u5408",
  online_battle_end_stat_my_alive: "\u5DF1\u65B9\u5B58\u6D3B",
  online_battle_end_stat_opp_alive: "\u5BF9\u624B\u5B58\u6D3B",
  online_battle_energy: "\u80FD\u91CF {{energy}}",
  online_battle_energy_cap: "\u80FD\u91CF {{energy}}/{{cap}}",
  online_battle_side_my: "\u6211\u65B9",
  online_battle_side_opponent: "\u5BF9\u624B",
  online_battle_fallback_player: "\u73A9\u5BB6",
  battle_switch_count: "\u53EF\u9009 {{num}} \u53EA",
  battle_switch_confirm: "\u786E\u8BA4\u4EA4\u6362",
  battle_switch_empty: "\u65E0\u53EF\u6362\u7CBE\u7075",
  battle_resonance_armed_hint: "\u5171\u9E23\u5DF2\u5C31\u7EEA \u2014 \u63D0\u4EA4\u540E\u751F\u6548",
  battle_resonance_armed_wish: "\u613F\u529B\u5F3A\u5316\u5DF2\u5C31\u7EEA \u2014 \u9996\u6280\u80FD\u5DF2\u66FF\u6362\u4E3A\u613F\u529B\u51B2\u51FB",
  battle_resonance_armed_evolution: "\u8FDB\u5316\u4E4B\u529B\u5DF2\u5C31\u7EEA \u2014 \u63D0\u4EA4\u540E\u89E6\u53D1\u9996\u9886\u5316",
  battle_resonance_armed_photosynthesis: "\u5149\u5408\u6CBB\u6108\u5DF2\u5C31\u7EEA \u2014 \u63D0\u4EA4\u540E\u6062\u590D50%\u751F\u547D",
  battle_resonance_left: "\u5171\u9E23\u5269 {{count}}",
  battle_resonance_left_one: "\u5171\u9E23\u5269 {{count}}",
  battle_resonance_left_other: "\u5171\u9E23\u5269 {{count}}",
  battle_resonance_cooldown: "\u5171\u9E23\u51B7\u5374 {{count}} \u56DE\u5408",
  battle_resonance_cooldown_one: "\u5171\u9E23\u51B7\u5374 {{count}} \u56DE\u5408",
  battle_resonance_cooldown_other: "\u5171\u9E23\u51B7\u5374 {{count}} \u56DE\u5408",
  battle_devotion_item: "\u5949\u732E\xB7{{name}}\xD7{{count}}",
  battle_devotion_item_one: "\u5949\u732E\xB7{{name}}\xD7{{count}}",
  battle_devotion_item_other: "\u5949\u732E\xB7{{name}}\xD7{{count}}",
  battle_choice_title: "\u9009\u62E9\u6280\u80FD\u5206\u652F",
  battle_choice_light: "\u660E",
  battle_choice_dark: "\u6697",
  battle_choice_hint: "\u70B9\u51FB\u5373\u9009\u62E9\u5E76\u5173\u95ED",
  battle_bloodline_badge: "\u8840\u8109",
  battle_bloodline_leader_badge: "\u9996\u9886",
  battle_unknown_pet_short: "\u672A\u77E5\u7CBE\u7075{{id}}",
  battle_unknown_player_short: "\u73A9\u5BB6{{id}}",
  battle_banner_title: "\u{1F4E3} \u672C\u56DE\u5408\u6218\u51B5",
  battle_banner_fast_forward: "\u5FEB\u8FDB",
  battle_damage_crit: "\u66B4\u51FB",
  battle_weather_none: "\u65E0\u5929\u6C14",
  battle_weather_turns_left: "\uFF08\u5269 {{turns}} \u56DE\u5408\uFF09",
  battle_skill_cost: "\u8017\u80FD {{cost}}",
  battle_info_status: "\u72B6\u6001",
  battle_info_six_stats: "\u516D\u7EF4",
  battle_info_speed_compare: "\u901F\u5EA6\u5BF9\u6BD4",
  battle_info_weakness: "\u5F31\u70B9\u62B5\u6297",
  battle_info_no_matchup: "\u65E0\u514B\u5236\u5173\u7CFB",
  battle_info_trait: "\u7279\u6027",
  battle_info_skills: "\u643A\u5E26\u6280\u80FD",
  battle_info_pow_cost: "\u5A01 {{power}} \xB7 \u8017 {{cost}}",
  battle_info_power: "\u5A01\u529B {{power}}",
  battle_cat_physical: "\u653B\u51FB",
  battle_cat_magical: "\u9B54\u653B",
  battle_cat_defense: "\u9632\u5FA1",
  battle_cat_status: "\u72B6\u6001",
  online_battle_end_reason: "\u7ED3\u675F\u539F\u56E0\uFF1A{{reason}}",
  online_battle_idempotent: "\u5E42\u7B49",
  online_battle_new_record: "\u65B0\u8BB0\u5F55",
  online_battle_view_leaderboard: "\u67E5\u770B\u6392\u884C\u699C",
  online_battle_another_round: "\u518D\u6765\u4E00\u5C40",
  online_battle_vs: "{{name}}",
  online_battle_round_info: "\u56DE\u5408 {{turn}} \uFF5C {{phase}}",
  online_battle_phase_battling: "\u5BF9\u5C40\u4E2D",
  online_battle_phase_preparing: "\u51C6\u5907\u4E2D",
  online_battle_energy_label: "\u80FD\u91CF {{energy}}",
  online_battle_power_short: "\u5A01\u529B {{power}}",
  online_battle_no_usable_skill: "\u5F53\u524D\u7CBE\u7075\u65E0\u53EF\u7528\u6280\u80FD",
  online_battle_wait_opponent: "\u7B49\u5F85\u5BF9\u624B\u884C\u52A8...",
  online_battle_forfeit: "\u6295\u964D\u8BA4\u8F93",
  online_battle_wait_opponent_join: "\u7B49\u5F85\u5BF9\u624B\u5165\u573A...",
  online_battle_wait_battle_start: "\u7B49\u5F85\u5BF9\u6218\u5F00\u59CB..",
  online_battle_battle_log_hint: "\u5BF9\u5C40\u5373\u5C06\u5F00\u59CB\uFF0C\u8BF7\u786E\u8BA4\u9996\u53D1\u7CBE\u7075\u3002",
  online_battle_log_title: "\u6218\u6597\u65E5\u5FD7",
  online_battle_full_log: "\u5B8C\u6574\u65E5\u5FD7",
  online_battle_log_turn_n: "\u56DE\u5408 {{turn}}",
  online_battle_log_turn_zero: "\u5F00\u5C40",
  online_battle_log_empty: "\u672C\u5BF9\u5C40\u65E0\u56DE\u5408\u4E8B\u4EF6\u6570\u636E",
  online_battle_log_rounds_count: "\u5171 {{count}} \u56DE\u5408",
  online_battle_log_rounds_count_one: "\u5171 {{count}} \u56DE\u5408",
  online_battle_log_rounds_count_other: "\u5171 {{count}} \u56DE\u5408",
  online_battle_log_turn_in_progress: "\u56DE\u5408 {{turn}}\uFF08\u8FDB\u884C\u4E2D\uFF09",
  online_battle_coin_reward: "\u5BF9\u5C40\u5956\u52B1 +{{reward}} \u6D1B\u5955\u5E01",
  online_battle_reconnected_toast: "\u5DF2\u6062\u590D\u5BF9\u6218",
  online_battle_reconnect_countdown: "\u8FDE\u63A5\u5DF2\u65AD\u5F00\uFF0C{{seconds}} \u79D2\u5185\u81EA\u52A8\u91CD\u8FDE",
  online_battle_reconnect_grace_expired: "\u5DF2\u8D85\u51FA\u91CD\u8FDE\u5BBD\u9650\u671F\uFF0C\u53EF\u5C1D\u8BD5\u7ACB\u5373\u91CD\u8FDE",
  online_battle_reconnect_attempt: "\u7B2C {{attempt}} \u6B21\u5C1D\u8BD5 \xB7 \u4E0B\u6B21\u91CD\u8FDE\uFF1A{{seconds}} \u79D2\u540E",
  online_battle_end_turn: "\u56DE\u5408\u7ED3\u675F",
  online_battle_pick_action_hint: "\u8BF7\u5148\u9009\u62E9\u64CD\u4F5C",
  online_battle_pending_switch: "\u6362\u4EBA\uFF1A{{name}}",
  online_battle_cancel_select: "\u53D6\u6D88\u9009\u62E9",
  online_ready_rank_placeholder: "\u5206\u6BB5\u4FE1\u606F",
  online_ready_room_chip: "\u623F\u95F4 {{roomId}}",
  online_ready_exit: "\u9000\u51FA",
  online_battle_evolution_subtitle: "\u7CBE\u7075\u89E6\u53D1\u4E86\u8FDB\u5316\u4E4B\u529B\uFF0C\u8BF7\u9009\u62E9\u8FDB\u5316\u65B9\u5411",
  online_battle_evolution_trait: "\u7279\u6027\uFF1A{{trait}}",
  selfcombat_evolution_subtitle: "{{name}} \u4F7F\u7528\u4E86\u8FDB\u5316\u4E4B\u529B\uFF0C\u8BF7\u9009\u62E9\u8FDB\u5316\u65B9\u5411",
  online_battle_evolution_fallback_hint: "\u65E0\u53EF\u7528\u8FDB\u5316\u65B9\u5411\uFF08\u65B9\u5411\u6570\u636E\u7F3A\u5931\uFF09\uFF0C\u5C06\u6309\u9ED8\u8BA4\u65B9\u5411\u8FDB\u5316",
  online_battle_evolution_fallback_confirm: "\u786E\u8BA4\u8FDB\u5316",
  online_battle_evolution_confirm: "\u786E\u8BA4",
  custom_room_title: "\u81EA\u5EFA\u623F\u95F4",
  custom_room_creating: "\u6B63\u5728\u521B\u5EFA/\u52A0\u5165\u623F\u95F4...",
  custom_room_copy: "\u590D\u5236\u623F\u95F4\u7801",
  custom_room_copied: "\u5DF2\u590D\u5236 \u2713",
  custom_room_code_label: "\u623F\u95F4\u7801",
  custom_room_wait_host: "\u7B49\u5F85\u5BF9\u624B\u52A0\u5165...\uFF08\u5C06\u623F\u95F4\u7801\u5206\u4EAB\u7ED9\u597D\u53CB\uFF09",
  custom_room_opponent_joined: "\u5BF9\u624B\u300C{{name}}\u300D\u5DF2\u52A0\u5165",
  custom_room_enter_battle: "\u8FDB\u5165\u5BF9\u6218...",
  custom_room_leave: "\u79BB\u5F00\u623F\u95F4",
  custom_room_input_join_code: "\u8F93\u5165\u597D\u53CB\u7684\u623F\u95F4\u7801\u52A0\u5165\u5BF9\u6218",
  custom_room_code_placeholder: "6 \u4F4D\u623F\u95F4\u7801",
  custom_room_join: "\u52A0\u5165\u623F\u95F4",
  custom_room_create: "\u521B\u5EFA\u623F\u95F4",
  custom_room_select_team_hint: "\u8BF7\u5148\u5728 Showdown \u4E2D\u9009\u62E9\u4E00\u652F\u51FA\u6218\u9635\u5BB9",
  custom_room_no_team: "\u6682\u65E0\u961F\u4F0D\uFF0C\u8BF7\u5148\u5230\u300C\u5C0F\u961F\u300D\u9875\u521B\u5EFA\u961F\u4F0D",
  custom_room_enter_battle_short: "\u5F00\u59CB\u5BF9\u6218",
  custom_room_paste: "\u7C98\u8D34\u52A0\u5165",
  custom_room_paste_invalid: "\u526A\u8D34\u677F\u4E2D\u6CA1\u6709 6 \u4F4D\u623F\u95F4\u7801",
  custom_room_recreate: "\u91CD\u65B0\u521B\u5EFA",
  custom_room_close: "\u5173\u95ED",
  custom_room_copy_failed: "\u590D\u5236\u5931\u8D25\uFF0C\u8BF7\u624B\u52A8\u957F\u6309/\u9009\u62E9\u623F\u95F4\u7801\u590D\u5236",
  custom_room_version_blocked: "\u68C0\u6D4B\u5230\u65B0\u7248\u672C\uFF0C\u8BF7\u5237\u65B0\u9875\u9762\u540E\u518D\u5F00\u59CB\u5BF9\u6218",
  custom_room_need_team: "\u8BF7\u5148\u5728\u300C\u5C0F\u961F\u300D\u9875\u521B\u5EFA\u51FA\u6218\u961F\u4F0D",
  custom_room_joined_host: "\u5DF2\u52A0\u5165\u623F\u95F4\uFF08\u623F\u4E3B\uFF1A{{name}}\uFF09",
  custom_room_joined_waiting: "\u5DF2\u52A0\u5165\u623F\u95F4\uFF0C\u7B49\u5F85\u623F\u4E3B\u5F00\u59CB\u5BF9\u6218...",
  custom_room_create_response_invalid: "\u521B\u5EFA\u5931\u8D25\uFF1A\u54CD\u5E94\u7F3A\u5C11\u623F\u95F4\u4FE1\u606F",
  custom_room_create_failed: "\u521B\u5EFA\u5931\u8D25\uFF1A{{msg}}",
  custom_room_create_failed_generic: "\u521B\u5EFA\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  custom_room_error_closed: "\u623F\u95F4\u5DF2\u8FC7\u671F\u6216\u5DF2\u5173\u95ED",
  custom_room_code_invalid: "\u8BF7\u8F93\u5165 6 \u4F4D\u623F\u95F4\u7801",
  custom_room_join_response_invalid: "\u52A0\u5165\u5931\u8D25\uFF1A\u54CD\u5E94\u7F3A\u5C11\u623F\u95F4\u4FE1\u606F",
  custom_room_join_failed: "\u52A0\u5165\u5931\u8D25\uFF1A{{msg}}",
  custom_room_join_failed_generic: "\u52A0\u5165\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  custom_room_room_not_found: "\u623F\u95F4\u4E0D\u5B58\u5728\u6216\u5DF2\u5173\u95ED",
  custom_room_start_failed: "\u5F00\u59CB\u5931\u8D25\uFF1A{{msg}}",
  custom_room_start_failed_generic: "\u5F00\u59CB\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  custom_room_start_conflict: "\u6682\u65F6\u65E0\u6CD5\u5F00\u59CB\uFF1A\u5BF9\u624B\u672A\u52A0\u5165\u3001\u5DF2\u79BB\u7EBF\u6216\u5BF9\u5C40\u5DF2\u5F00\u59CB",
  custom_room_start_not_host: "\u53EA\u6709\u623F\u4E3B\u624D\u80FD\u5F00\u59CB\u5BF9\u6218",
  custom_room_return_room: "\u8FD4\u56DE\u623F\u95F4",
  online_battle_recovered_session: "\u5DF2\u6062\u590D\u4E0A\u5C40\u5BF9\u6218\uFF0C\u6B63\u5728\u91CD\u65B0\u8FDE\u63A5\u2026",
  online_battle_reconnect_failed: "\u5BF9\u5C40\u5DF2\u5931\u6548\uFF0C\u65E0\u6CD5\u91CD\u65B0\u8FDE\u63A5",
  skill_name_tackle: "\u649E\u51FB",
  battle_assistant_analyzing: "\u5206\u6790\u4E2D\u2026",
  battle_assistant_reanalyze: "\u91CD\u65B0\u5206\u6790",
  battle_assistant_speed_click_to_view: "\u70B9\u51FB\u67E5\u770B",
  battle_assistant_lead_suggestion_title: "\u9996\u53D1\u5EFA\u8BAE",
  battle_assistant_speed_value: "\u901F\u5EA6 {{range}}",
  battle_assistant_speed_iv: "\u901F\u5EA6\u4E2A\u4F53: {{range}}",
  battle_assistant_click_to_start: "\u70B9\u51FB\u53CC\u65B9\u7CBE\u7075\u5934\u50CF\u9009\u62E9\u9996\u53D1\uFF0C\u53CC\u65B9\u90FD\u9009\u5B9A\u540E\u53EF\u5F00\u59CB\u5BF9\u5C40",
  battle_assistant_select_my_team: "\u4ECE\u961F\u4F0D\u5E93\u9009\u62E9",
  battle_assistant_change_team: "\u66F4\u6362\u961F\u4F0D",
  battle_assistant_team_count: "\uFF08{{count}}/6 \u53EA\uFF09",
  battle_assistant_resonance_configured: "\u5171\u9E23\u9B54\u6CD5\u5DF2\u914D\u7F6E",
  battle_assistant_select_team_hint: "\u8BF7\u5148\u4ECE\u961F\u4F0D\u5E93\u4E2D\u9009\u62E9\u4E00\u65B9\uFF086 \u69FD\u4F4D\uFF09\u9635\u5BB9\uFF1B\u82E5\u65E0\u961F\u4F0D\uFF0C\u53EF\u5148\u5728\u5C0F\u961F\u9875\u521B\u5EFA\u3002",
  battle_assistant_select_team_modal: "\u9009\u62E9\u6211\u65B9\u9635\u5BB9",
  battle_assistant_no_team_in_picker: "\u6682\u65E0\u961F\u4F0D\uFF0C\u8BF7\u5148\u5728\u5C0F\u961F\u9875\u521B\u5EFA\u6EE1\u7F16\u961F\u4F0D",
  battle_assistant_team_pet_count: "\u51FA\u52E4 {{count}}/6 \u53EA",
  battle_assistant_team_incomplete: "\uFF08\u9635\u5BB9\u4E0D\u8DB3 6 \u53EA\uFF0C\u4E0D\u53EF\u9009\u62E9\uFF09",
  battle_assistant_remove_slot: "\u79FB\u9664\u8BE5\u69FD\u4F4D",
  battle_scan_title: "\u6218\u6597\u52A9\u624B \xB7 \u622A\u56FE\u8BC6\u522B",
  battle_scan_heading: "\u622A\u56FE\u8BC6\u522B\u529F\u80FD\u5F00\u53D1\u4E2D",
  battle_scan_desc: "\u6B63\u5F0F\u4E0A\u7EBF\u540E\uFF0C\u4F60\u53EF\u4EE5\u62CD\u6444\u6216\u4E0A\u4F20\u6E38\u620F\u5185\u6218\u6597\u622A\u56FE\uFF0CAI \u5C06\u81EA\u52A8\u8BC6\u522B\u53CC\u65B9\u9635\u5BB9\u5E76\u57FA\u4E8E\u4F60\u5F53\u524D\u9009\u62E9\u7684\u9635\u5BB9\u7ED9\u51FA\u64CD\u4F5C\u5EFA\u8BAE\u3002",
  battle_scan_pick_photo: "\u4ECE\u76F8\u518C\u9009\u62E9\u622A\u56FE",
  battle_scan_take_photo: "\u62CD\u6444\u6E38\u620F\u622A\u56FE",
  backpack_photosynthesis: "\u5149\u5408\u6CBB\u6108",
  backpack_photosynthesis_desc: "\u6062\u590D 50% \u6700\u5927\u751F\u547D\u503C",
  backpack_btn: "\u80CC\u5305",
  backpack_resonance: "\u5171\u9E23\u9B54\u6CD5",
  backpack_willpower: "\u613F\u529B\u5F3A\u5316",
  backpack_willpower_desc: "\u672C\u56DE\u5408\u9996\u6280\u80FD\u66FF\u6362\u4E3A\u613F\u529B\u51B2\u51FB",
  backpack_evolution: "\u8FDB\u5316\u4E4B\u529B",
  backpack_evolution_desc: "\u9996\u9886\u8840\u8109\u8FDB\u5316\uFF08\u9996\u9886\u5316\uFF09",
  ready_no_pets: "\u961F\u4F0D\u4E2D\u6CA1\u6709\u7CBE\u7075\uFF0C\u8BF7\u5148\u5728\u201C\u914D\u7F6E\u201D\u4E2D\u521B\u5EFA",
  msg_center_menu_title: "\u83DC\u5355",
  conversation_no_preview: "\u6682\u65E0\u6D88\u606F",
  conversation_menu_title: "\u4F1A\u8BDD\u64CD\u4F5C",
  conversation_delete_message: "\u5220\u9664\u540E\u4EC5\u4ECE\u4F60\u7684\u5217\u8868\u4E2D\u79FB\u9664\uFF0C\u5BF9\u65B9\u4E0D\u53D7\u5F71\u54CD\u3002\u786E\u5B9A\u5220\u9664\u5417\uFF1F",
  conversation_unknown_user: "\u672A\u77E5\u7528\u6237",
  chat_send_failed: "\u53D1\u9001\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\uFF08\u670D\u52A1\u7AEF\u4E0D\u53EF\u7528\u6216\u672A\u767B\u5F55\uFF09",
  chat_send_blocked: "\u4F60\u5DF2\u88AB\u5BF9\u65B9\u62C9\u9ED1\uFF0C\u65E0\u6CD5\u53D1\u9001\u6D88\u606F",
  chat_connected: "\u5DF2\u8FDE\u63A5",
  login_title_app: "\u6D1B\u5955\u5BF9\u6218",
  login_password_placeholder: "\u8BF7\u8F93\u5165\u5BC6\u7801",
  login_submit_loading: "\u63D0\u4EA4\u4E2D\u2026",
  leaderboard_matches_format: "{{matches}} \u573A \xB7 \u80DC\u7387 {{rate}}%",
  leaderboard_rating_label: "\u8BC4\u5206",
  analytics_empty_data: "\u6682\u65E0\u5BF9\u5C40\u6570\u636E",
  analytics_refreshing: "\u5237\u65B0\u4E2D\u2026",
  analytics_refresh_btn: "\u21BB \u5237\u65B0",
  analytics_tab_overview: "\u603B\u89C8",
  analytics_tab_pets: "\u7CBE\u7075\u4F7F\u7528",
  analytics_tab_teams: "\u70ED\u95E8\u9635\u5BB9",
  analytics_stat_total_matches: "\u603B\u5BF9\u5C40\u6570",
  analytics_stat_unique_players: "\u72EC\u7ACB\u73A9\u5BB6",
  analytics_stat_avg_rating: "\u5E73\u5747\u8BC4\u5206",
  analytics_stat_avg_turns: "\u5E73\u5747\u56DE\u5408\u6570",
  analytics_resonance_prefix: "\u5171\u9E23\uFF1A",
  proposal_category_balance: "\u5E73\u8861\u6027\u8C03\u6574",
  proposal_category_feature: "\u65B0\u529F\u80FD",
  proposal_category_rule: "\u89C4\u5219\u5EFA\u8BAE",
  proposal_category_other: "\u5176\u4ED6",
  proposal_status_voting: "\u6295\u7968\u4E2D",
  proposal_status_implemented: "\u5DF2\u5B9E\u73B0",
  proposal_status_draft: "\u8349\u7A3F",
  proposal_list_login_confirm: "\u6295\u7968/\u53D1\u5E03\u63D0\u6848\u9700\u8981\u767B\u5F55\u8D26\u53F7\u3002\n\n\u70B9\u51FB\u300C\u786E\u5B9A\u300D\u524D\u5F80\u767B\u5F55\u3002",
  proposal_list_vote_failed: "\u6295\u7968\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  proposal_list_publish_confirm: "\u53D1\u5E03\u63D0\u6848\u9700\u8981\u767B\u5F55\u8D26\u53F7\u3002\n\n\u70B9\u51FB\u300C\u786E\u5B9A\u300D\u524D\u5F80\u767B\u5F55\u3002",
  proposal_list_publish_failed: "\u63D0\u6848\u53D1\u5E03\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  proposal_list_empty_hint: "\u8FD8\u6CA1\u6709\u63D0\u6848\uFF0C\u6765\u63D0\u51FA\u7B2C\u4E00\u6761\u5EFA\u8BAE\u5427",
  proposal_list_title_placeholder: "\u63D0\u6848\u6807\u9898\uFF08\u4E00\u53E5\u8BDD\u8BF4\u660E\u5EFA\u8BAE\uFF09",
  proposal_list_content_placeholder: "\u63D0\u6848\u5185\u5BB9\uFF08\u80CC\u666F / \u65B9\u6848 / \u9884\u671F\u6548\u679C\uFF09",
  proposal_list_publish_btn: "\u53D1\u5E03\u63D0\u6848",
  proposal_list_publishing: "\u53D1\u5E03\u4E2D\u2026",
  proposal_detail_load_failed: "\u63D0\u6848\u52A0\u8F7D\u5931\u8D25",
  proposal_detail_not_found: "\u63D0\u6848\u4E0D\u5B58\u5728",
  proposal_detail_back: "\u8FD4\u56DE\u63D0\u6848\u5217\u8868",
  proposal_detail_timeline: "\u65F6\u95F4\u7EBF",
  proposal_detail_timeline_empty: "\u6682\u65E0\u65F6\u95F4\u7EBF\u8BB0\u5F55",
  proposal_detail_vote_for: "\u{1F44D} \u8D5E\u6210",
  proposal_detail_vote_against: "\u{1F44E} \u53CD\u5BF9",
  proposal_detail_vote_hint: "\u53EF\u6539\u7968\uFF0C\u6295\u7968\u8BB0\u5F55\u8BA1\u5165\u65F6\u95F4\u7EBF",
  article_detail_not_found: "\u6587\u7AE0\u4E0D\u5B58\u5728",
  article_detail_comment_send_failed: "\u8BC4\u8BBA\u53D1\u9001\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  article_detail_like_failed: "\u70B9\u8D5E\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  article_detail_dislike_failed: "\u70B9\u8E29\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  article_detail_comment_placeholder: "\u5199\u4E0B\u4F60\u7684\u8BC4\u8BBA\u2026",
  article_detail_comment_sending: "\u53D1\u9001\u4E2D\u2026",
  article_detail_no_comments: "\u6682\u65E0\u8BC4\u8BBA\uFF0C\u6765\u62A2\u6C99\u53D1\u5427",
  user_profile_follow_login_confirm: "\u5173\u6CE8\u9700\u8981\u767B\u5F55\u8D26\u53F7\u3002\u70B9\u51FB\u300C\u786E\u5B9A\u300D\u524D\u5F80\u767B\u5F55\u3002",
  user_profile_lineup_no_members: "\uFF08\u65E0\u6210\u5458\u6570\u636E\uFF09",
  user_profile_not_found: "\u7528\u6237\u4E0D\u5B58\u5728\u6216\u5DF2\u6CE8\u9500",
  user_profile_load_failed: "\u65E0\u6CD5\u52A0\u8F7D\u7528\u6237\u8D44\u6599\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC",
  edit_profile_sync_failed: "\u6635\u79F0\u5DF2\u4FDD\u5B58\u5230\u672C\u5730\uFF0C\u4F46\u670D\u52A1\u7AEF\u540C\u6B65\u5931\u8D25\uFF08\u8BF7\u68C0\u67E5\u767B\u5F55\u72B6\u6001\uFF09",
  edit_profile_saving: "\u4FDD\u5B58\u4E2D\u2026",
  term_glossary_count_suffix: "\u4E2A\u672F\u8BED",
  term_glossary_no_match: "\u6CA1\u6709\u5339\u914D\u7684\u672F\u8BED",
  term_glossary_group_empty: "\u6682\u65E0{{group}}\u7C7B\u672F\u8BED",
  term_glossary_load_failed: "\u672F\u8BED\u6570\u636E\u52A0\u8F7D\u5931\u8D25",
  term_glossary_not_found: "\u672F\u8BED\u4E0D\u5B58\u5728\u6216\u5DF2\u5220\u9664\u3002",
  term_glossary_back: "\u8FD4\u56DE\u6548\u679C\u540D\u8BCD",
  term_glossary_alias: "\u522B\u540D\uFF1A",
  term_glossary_related_pets: "\u5173\u8054\u7CBE\u7075",
  term_glossary_related_skills: "\u5173\u8054\u6280\u80FD",
  term_glossary_related_terms: "\u76F8\u5173\u672F\u8BED",
  term_glossary_trait: "\u7279\u6027\uFF1A",
  term_glossary_no_related: "\u6682\u65E0\u5173\u8054\u5B9E\u4F53",
  term_glossary_container_pets_title: "\u591A\u6548\u679C\u7279\u6027\u547D\u4E2D",
  term_glossary_container_pets_sub: "\u901A\u8FC7\u300C\u7A00\u517D\u82B1\u857E\u300D\u300C\u5951\u7EA6\u7684\u5F62\u72B6\u300D\u7B49\u591A\u6548\u679C\u7279\u6027\u7684\u5355\u6761\u6548\u679C\u547D\u4E2D",
  term_glossary_container_skills_title: "\u591A\u6548\u679C\u6280\u80FD\u547D\u4E2D",
  term_detail_title: "\u672F\u8BED\u8BE6\u60C5",
  term_glossary_container_skills_sub: "\u901A\u8FC7\u300C\u6298\u5C04\u300D\u7B49\u591A\u6548\u679C\u6280\u80FD\u7684\u5355\u6761\u6548\u679C\u547D\u4E2D",
  term_glossary_trait_hint: "\u4EE5\u4E0B\u7CBE\u7075\u901A\u8FC7\u7279\u6027\u63CF\u8FF0\u5339\u914D\uFF0C\u5C5E\u4E8E{{label}}\uFF0C\u4EC5\u5339\u914D\u6548\u679C",
  term_glossary_trait_buff: "\u7279\u6027\u589E\u76CA",
  term_glossary_trait_debuff: "\u7279\u6027\u51CF\u76CA",
  term_glossary_matched_effect: "\u547D\u4E2D\u6548\u679C",
  team_edit_select_pet: "\u9009\u62E9\u7CBE\u7075",
  team_edit_search_pet_name: "\u641C\u7D22\u7CBE\u7075\u540D\u79F0\u2026",
  team_edit_random_pet: "\u968F\u673A\u7CBE\u7075",
  team_edit_random_pet_desc: "\u5927\u5E08\u4EE5\u4E0B\u53EF\u643A\u5E26\uFF0C\u6BCF\u5C40\u7531\u7CFB\u7EDF\u968F\u673A\u62BD\u53D6\uFF08\u53EF\u6307\u5B9A\u5C5E\u6027\uFF09",
  team_edit_random_type_title: "\u968F\u673A\u7CBE\u7075 \xB7 \u6307\u5B9A\u5C5E\u6027",
  team_edit_random_type_desc: "\u5927\u5E08\u4EE5\u4E0B\u53EF\u643A\u5E26\uFF0C\u6BCF\u5C40\u7531\u7CFB\u7EDF\u968F\u673A\u62BD\u53D6\uFF1B\u53EF\u4E0D\u6307\u5B9A\u5C5E\u6027\uFF08\u7EAF\u968F\u673A\uFF09",
  team_edit_no_type_specified: "\u4E0D\u6307\u5B9A\u5C5E\u6027",
  team_edit_not_exist: "\u961F\u4F0D\u4E0D\u5B58\u5728\u6216\u5DF2\u5220\u9664\u3002",
  team_edit_back_to_party: "\u8FD4\u56DE\u961F\u4F0D",
  team_edit_same_family_conflict: "\u65E0\u6CD5\u4E0A\u9635\u540C\u5BB6\u65CF\u7CBE\u7075",
  team_edit_ai_propose: "AI \u5B8C\u5584\u9635\u5BB9",
  team_edit_ai_title: "AI \u5B8C\u5584",
  team_edit_ai_candidate: "\u5EFA\u8BAE\uFF1A{{name}}",
  team_edit_ai_uncovered: "\u5F53\u524D\u672A\u8986\u76D6\u5C5E\u6027",
  team_edit_ai_basis: "\u4F9D\u636E",
  team_edit_ai_adopt: "\u91C7\u7EB3",
  team_edit_ai_rotate: "\u6362\u4E00\u4E2A",
  team_edit_clipboard_empty: "\u526A\u8D34\u677F\u4E3A\u7A7A",
  team_edit_lineup_parse_failed: "\u9635\u5BB9\u7801\u89E3\u6790\u5931\u8D25\u6216\u672A\u5339\u914D\u5230\u7CBE\u7075",
  team_edit_lineup_duplicate_family: "\u9635\u5BB9\u7801\u542B\u4E0E\u73B0\u9635\u5BB9\u91CD\u590D\u7684\u5BB6\u65CF\u7CBE\u7075",
  team_edit_clipboard_read_failed: "\u526A\u8D34\u677F\u8BFB\u53D6\u5931\u8D25\uFF08\u6D4F\u89C8\u5668\u53EF\u80FD\u672A\u6388\u6743\uFF09\uFF0C\u8BF7\u624B\u52A8\u7C98\u8D34",
  team_edit_select_pet_first: "\u8BF7\u81F3\u5C11\u9009\u62E9\u4E00\u53EA\u7CBE\u7075\u540E\u518D\u5206\u7C7B",
  team_edit_lineup_copied_share: "\u9635\u5BB9\u7801\u5DF2\u590D\u5236\u5230\u526A\u8D34\u677F\uFF0C\u53EF\u7C98\u8D34\u5206\u4EAB\u7ED9\u597D\u53CB",
  team_edit_share_failed: "\u5206\u4EAB\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  team_edit_lineup_copied: "\u9635\u5BB9\u7801\u5DF2\u590D\u5236\u5230\u526A\u8D34\u677F",
  team_edit_lineup_copied_warnings: "\u9635\u5BB9\u7801\u5DF2\u590D\u5236\uFF08{{count}} \u6761\u8B66\u544A\uFF09",
  team_edit_copy_need_member: "\u8BF7\u81F3\u5C11\u9009\u62E9\u4E00\u53EA\u7CBE\u7075\u540E\u518D\u590D\u5236",
  team_edit_copy_failed: "\u590D\u5236\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  team_edit_save_first_to_share: "\u8BF7\u5148\u4FDD\u5B58\u9635\u5BB9\uFF0C\u518D\u5207\u6362\u5230\u516C\u5F00\u9635\u5BB9\u53D1\u5E03",
  team_edit_confirm_switch_shared: "\u5207\u6362\u4E3A\u516C\u5F00\u9635\u5BB9\uFF1A\u4FDD\u5B58\u540E\u9635\u5BB9\u5C06\u540C\u6B65\u5171\u4EAB\u5230\u9635\u5BB9\u5E7F\u573A\u3002\u786E\u8BA4\u5207\u6362\uFF1F",
  team_edit_confirm_switch_private: "\u5207\u6362\u4E3A\u79C1\u6709\u9635\u5BB9\uFF1A\u4FDD\u5B58\u5C06\u4E0D\u518D\u540C\u6B65\u5E7F\u573A\uFF0C\u5DF2\u5206\u4EAB\u7684\u7248\u672C\u4FDD\u6301\u4E0D\u53D8\u3002\u786E\u8BA4\u5207\u6362\uFF1F",
  team_edit_skill_slot_full: "\u6280\u80FD\u69FD\u5DF2\u6EE1\uFF0C\u8BF7\u5148\u79FB\u9664\u4E00\u4E2A\u6280\u80FD",
  team_edit_select_at_least_one: "\u81F3\u5C11\u9009\u62E9\u4E00\u53EA\u7CBE\u7075",
  team_edit_no_magic_confirm: "\u672A\u914D\u7F6E\u5171\u9E23\u9B54\u6CD5\uFF0C\u662F\u5426\u4FDD\u5B58",
  team_edit_mode_shared: "\u516C\u5F00\u9635\u5BB9 \xB7 \u540C\u6B65\u5171\u4EAB\u5230\u9635\u5BB9\u5E7F\u573A",
  team_edit_mode_private: "\u79C1\u6709\u9635\u5BB9 \xB7 \u4FDD\u5B58\u5728\u672C\u5730\u548C\u4E91\u7AEF\uFF0C\u4EC5\u81EA\u5DF1\u53EF\u89C1",
  team_edit_name_placeholder: "\u961F\u4F0D\u540D\u79F0",
  team_edit_lineup_slots: "\u9635\u5BB9\uFF086 \u69FD\uFF09",
  team_edit_no_magic: "\u65E0\u5171\u9E23\u9B54\u6CD5",
  team_edit_import_lineup: "\u5BFC\u5165\u9635\u5BB9\u7801",
  team_edit_reselect_pet: "\u91CD\u9009\u7CBE\u7075",
  team_edit_import_warnings_title: "\u5BFC\u5165\u5B8C\u6210\uFF08\u6709\u8B66\u544A\uFF09",
  team_edit_import_warnings_ok: "\u77E5\u9053\u4E86",
  team_edit_copy_lineup: "\u590D\u5236\u9635\u5BB9\u7801",
  team_edit_share: "\u5206\u4EAB",
  team_edit_config: "\u914D\u7F6E",
  team_edit_use_existing_build: "\u4F7F\u7528\u5DF2\u6709\u914D\u7F6E",
  team_edit_form: "\u5F62\u6001",
  team_edit_tab_bloodline: "\u8840\u8109",
  team_edit_tab_qualification: "\u8D44\u8D28",
  team_edit_tab_skill: "\u6280\u80FD",
  team_edit_bloodline_none: "\u65E0\u8840\u8109",
  team_edit_bloodline_suffix: "\u7CFB\u8840\u8109",
  team_edit_bloodline_leader: "\u9996\u9886\u8840\u8109",
  team_edit_gulu_ball: "\u5495\u565C\u7403\uFF08\u5951\u7EA6\u7684\u5F62\u72B6\uFF09",
  team_edit_gulu_ball_desc: "\u5165\u573A\u65F6\u6839\u636E\u5495\u565C\u7403\u83B7\u5F97\u4E0D\u540C\u6548\u679C",
  team_edit_ball_unspecified: "\u672A\u6307\u5B9A",
  team_edit_ball_normal: "\u666E\u901A\u7403",
  team_edit_ball_normal_effect: "\u653B\u9632\u901F +5%",
  team_edit_ball_advanced: "\u9AD8\u7EA7\u7403",
  team_edit_ball_advanced_effect: "\u653B\u9632\u901F +10%",
  team_edit_ball_king: "\u56FD\u738B\u7403",
  team_edit_ball_king_effect: "\u653B\u9632\u901F +15%",
  team_edit_ball_beautiful: "\u7F8E\u5999\u7403",
  team_edit_ball_beautiful_effect: "\u964D\u4F4E\u5BF9\u624B 30% \u53CC\u653B\uFF0C\u81EA\u8EAB\u6280\u80FD\u5A01\u529B\u63D0\u5347 20 \u70B9",
  team_edit_ball_thermo: "\u8C03\u6E29\u7403",
  team_edit_ball_thermo_effect: "\u5BF9\u624B\u83B7\u5F97 4 \u5C42\u707C\u70E7 + 1 \u5C42\u51BB\u7ED3",
  team_edit_ball_photo: "\u5149\u5408\u7403",
  team_edit_ball_photo_effect: "\u5165\u573A\u6062\u590D 10% \u751F\u547D + \u589E\u52A0 40% \u9B54\u653B",
  team_edit_ball_net: "\u7F51\u515C\u7403",
  team_edit_ball_net_effect: "\u80FD\u8017 -1\uFF0C\u8FDE\u51FB\u6570 +1",
  team_edit_ball_insulated: "\u7EDD\u7F18\u7403",
  team_edit_ball_insulated_effect: "\u5165\u573A\u63D0\u5347 50 \u70B9\u901F\u5EA6\uFF0C\u5BF9\u624B\u83B7\u5F97 1 \u5C42\u4E2D\u6BD2",
  team_edit_ball_sand_washing: "\u6DD8\u6C99\u7403",
  team_edit_ball_sand_washing_effect: "\u5BF9\u624B\u901F\u5EA6 -40\uFF0C\u7269\u9632\u964D\u4F4E 40%\uFF0C\u8FDE\u51FB\u6570 -2",
  team_edit_ball_transform: "\u53D8\u5E7B\u7403",
  team_edit_ball_transform_effect: "\u589E\u52A0\u81EA\u8EAB 30% \u53CC\u9632\uFF0C\u5BF9\u624B\u83B7\u5F97 1 \u5C42\u661F\u9668",
  team_edit_ball_dark_star: "\u6697\u661F\u7403",
  team_edit_ball_dark_star_effect: "\u83B7\u5F97 30% \u5438\u8840\uFF0C\u6263\u9664\u5BF9\u9762 1 \u70B9\u80FD\u91CF",
  team_edit_ball_bellicose: "\u597D\u6218\u7403",
  team_edit_ball_bellicose_effect: "\u964D\u4F4E\u5BF9\u624B 40% \u9B54\u9632\uFF0C\u589E\u52A0\u81EA\u8EAB 40% \u7269\u653B",
  team_edit_ball_light_catching: "\u6355\u5149\u7403",
  team_edit_ball_light_catching_effect: "\u65E0\u6548\u679C",
  team_edit_ball_prism: "\u68F1\u955C\u7403",
  team_edit_ball_prism_effect: "\u4ECE\u5176\u4ED6 13 \u79CD\u7403\u6548\u679C\u4E2D\u968F\u673A\u9009\u4E00\u79CD\uFF0C\u6240\u6709\u6570\u503C\u51CF\u534A",
  team_edit_nature: "\u6027\u683C",
  team_edit_nature_plus: "\u52A0\u5C5E\u6027",
  team_edit_nature_minus: "\u51CF\u5C5E\u6027",
  team_edit_not_selected: "\u672A\u9009\u62E9",
  team_edit_skill: "\u6280\u80FD",
  position_rule_category_main: "\u4E3B\u5B9A\u4F4D",
  position_rule_category_role: "\u8054\u653B\u8054\u9632",
  position_rule_category_mark: "\u503E\u6CFB",
  position_rule_section_meaning: "\u6807\u7B7E\u542B\u4E49",
  position_rule_section_score: "\u6253\u5206\u660E\u7EC6",
  position_rule_total_score: "\u603B\u5206\uFF1A",
  position_rule_threshold: "\u9608\u503C\uFF1A{{value}}",
  team_edit_tags: "\u6807\u7B7E",
  team_edit_tag_main: "\u4E3B\u529B",
  team_edit_tag_backup: "\u5907\u7528",
  team_edit_tag_test: "\u6D4B\u8BD5",
  team_edit_desc_placeholder: "\u961F\u4F0D\u63CF\u8FF0\u2026",
  team_edit_save: "\u4FDD\u5B58\u961F\u4F0D",
  team_edit_select_build: "\u9009\u62E9\u72EC\u7ACB\u914D\u7F6E",
  team_edit_no_builds: "\u6682\u65E0\u72EC\u7ACB\u914D\u7F6E\uFF0C\u8BF7\u5148\u5728\u300C\u7CBE\u7075\u914D\u7F6E\u300D\u9875\u521B\u5EFA",
  team_edit_no_rule_desc: "\u6682\u65E0\u8BF4\u660E",
  pet_build_edit_search_pet_name: "\u641C\u7D22\u7CBE\u7075\u540D\u79F0\u2026",
  pet_build_edit_stat_hp: "\u751F\u547D",
  pet_build_edit_stat_attack: "\u7269\u653B",
  pet_build_edit_stat_magic_attack: "\u9B54\u653B",
  pet_build_edit_stat_defense: "\u7269\u9632",
  pet_build_edit_stat_magic_defense: "\u9B54\u9632",
  pet_build_edit_stat_speed: "\u901F\u5EA6",
  pet_build_edit_bloodline_none: "\u65E0\u8840\u8109",
  pet_build_edit_bloodline_suffix: "\u7CFB\u8840\u8109",
  pet_build_edit_bloodline_leader: "\u9996\u9886\u8840\u8109",
  pet_build_edit_ball_normal: "\u666E\u901A\u7403",
  pet_build_edit_ball_normal_effect: "\u653B\u9632\u901F +5%",
  pet_build_edit_ball_advanced: "\u9AD8\u7EA7\u7403",
  pet_build_edit_ball_advanced_effect: "\u653B\u9632\u901F +10%",
  pet_build_edit_ball_king: "\u56FD\u738B\u7403",
  pet_build_edit_ball_king_effect: "\u653B\u9632\u901F +15%",
  pet_build_edit_ball_beautiful: "\u7F8E\u5999\u7403",
  pet_build_edit_ball_beautiful_effect: "\u964D\u4F4E\u5BF9\u624B 30% \u53CC\u653B\uFF0C\u81EA\u8EAB\u6280\u80FD\u5A01\u529B\u63D0\u5347 20 \u70B9",
  pet_build_edit_ball_thermo: "\u8C03\u6E29\u7403",
  pet_build_edit_ball_thermo_effect: "\u5BF9\u624B\u83B7\u5F97 4 \u5C42\u707C\u70E7 + 1 \u5C42\u51BB\u7ED3",
  pet_build_edit_ball_photo: "\u5149\u5408\u7403",
  pet_build_edit_ball_photo_effect: "\u5165\u573A\u6062\u590D 10% \u751F\u547D + \u589E\u52A0 40% \u9B54\u653B",
  pet_build_edit_ball_net: "\u7F51\u515C\u7403",
  pet_build_edit_ball_net_effect: "\u80FD\u8017 -1\uFF0C\u8FDE\u51FB\u6570 +1",
  pet_build_edit_ball_insulated: "\u7EDD\u7F18\u7403",
  pet_build_edit_ball_insulated_effect: "\u5165\u573A\u63D0\u5347 50 \u70B9\u901F\u5EA6\uFF0C\u5BF9\u624B\u83B7\u5F97 1 \u5C42\u4E2D\u6BD2",
  pet_build_edit_ball_sand_washing: "\u6DD8\u6C99\u7403",
  pet_build_edit_ball_sand_washing_effect: "\u5BF9\u624B\u901F\u5EA6 -40\uFF0C\u7269\u9632\u964D\u4F4E 40%\uFF0C\u8FDE\u51FB\u6570 -2",
  pet_build_edit_ball_transform: "\u53D8\u5E7B\u7403",
  pet_build_edit_ball_transform_effect: "\u589E\u52A0\u81EA\u8EAB 30% \u53CC\u9632\uFF0C\u5BF9\u624B\u83B7\u5F97 1 \u5C42\u661F\u9668",
  pet_build_edit_ball_dark_star: "\u6697\u661F\u7403",
  pet_build_edit_ball_dark_star_effect: "\u83B7\u5F97 30% \u5438\u8840\uFF0C\u6263\u9664\u5BF9\u9762 1 \u70B9\u80FD\u91CF",
  pet_build_edit_ball_bellicose: "\u597D\u6218\u7403",
  pet_build_edit_ball_bellicose_effect: "\u964D\u4F4E\u5BF9\u624B 40% \u9B54\u9632\uFF0C\u589E\u52A0\u81EA\u8EAB 40% \u7269\u653B",
  pet_build_edit_ball_light_catching: "\u6355\u5149\u7403",
  pet_build_edit_ball_light_catching_effect: "\u65E0\u6548\u679C",
  pet_build_edit_ball_prism: "\u68F1\u955C\u7403",
  pet_build_edit_ball_prism_effect: "\u4ECE\u5176\u4ED6 13 \u79CD\u7403\u6548\u679C\u4E2D\u968F\u673A\u9009\u4E00\u79CD\uFF0C\u6240\u6709\u6570\u503C\u51CF\u534A",
  pet_build_edit_select_pet_first: "\u8BF7\u5148\u9009\u62E9\u7CBE\u7075",
  pet_build_edit_publish_need_login: "\u53D1\u5E03\u7CBE\u7075\u914D\u7F6E\u5230\u5E7F\u573A\u9700\u8981\u767B\u5F55\u8D26\u53F7\u3002\u672A\u767B\u5F55\u65F6\u53EA\u80FD\u4FDD\u5B58\u5728\u672C\u5730\u3002\u70B9\u51FB\u300C\u786E\u5B9A\u300D\u524D\u5F80\u767B\u5F55\u3002",
  pet_build_edit_update_success: "\u66F4\u65B0\u6210\u529F",
  pet_build_edit_publish_success: "\u53D1\u5E03\u6210\u529F",
  pet_build_edit_save_local_sync_fail: "\u672C\u5730\u5DF2\u4FDD\u5B58\uFF0C\u4F46\u5E7F\u573A\u540C\u6B65\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  pet_build_edit_save_local_sync_fail_reason: "\u672C\u5730\u5DF2\u4FDD\u5B58\uFF0C\u4F46\u5E7F\u573A\u540C\u6B65\u5931\u8D25\uFF1A{{msg}}",
  pet_build_edit_save_fail: "\u4FDD\u5B58\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  pet_build_edit_mode_shared: "\u516C\u5F00\u914D\u7F6E \xB7 \u6295\u7A3F\u5230\u7CBE\u7075\u914D\u7F6E\u5E7F\u573A",
  pet_build_edit_mode_private: "\u79C1\u6709\u914D\u7F6E \xB7 \u4EC5\u81EA\u5DF1\u53EF\u89C1",
  pet_build_edit_desc_label: "\u914D\u7F6E\u63CF\u8FF0\uFF08\u9009\u586B\uFF09",
  pet_build_edit_desc_placeholder: "\u7559\u7A7A\u81EA\u52A8\u4EE5\u300E\u7CBE\u7075\u540D\xB7\u5F62\u6001\u540D\u300F\u4E3A\u6807\u9898",
  pet_build_edit_publish_desc_label: "\u6295\u7A3F\u63CF\u8FF0\uFF08\u9009\u586B\uFF0C\u516C\u5F00\u6A21\u5F0F\u5C55\u793A\u5728\u5E7F\u573A\uFF09",
  pet_build_edit_publish_desc_placeholder: "\u5411\u5176\u4ED6\u73A9\u5BB6\u4ECB\u7ECD\u8FD9\u5957\u914D\u7F6E\u7684\u601D\u8DEF\u2026",
  pet_build_edit_switch_pet: "\u5207\u6362\u7CBE\u7075",
  pet_build_edit_bloodline: "\u8840\u8109",
  pet_build_edit_gulu_ball: "\u5495\u565C\u7403\uFF08\u5951\u7EA6\u7684\u5F62\u72B6\uFF09",
  pet_build_edit_gulu_ball_desc: "\u5165\u573A\u65F6\u6839\u636E\u5495\u565C\u7403\u83B7\u5F97\u4E0D\u540C\u6548\u679C",
  pet_build_edit_ball_unspecified: "\u672A\u6307\u5B9A",
  pet_build_edit_nature: "\u6027\u683C",
  pet_build_edit_nature_plus: "\u52A0\u5C5E\u6027",
  pet_build_edit_nature_minus: "\u51CF\u5C5E\u6027",
  nature_stat_plus_label: "\u52A0 {{stat}}",
  nature_stat_minus_label: "\u51CF {{stat}}",
  pet_build_edit_not_selected: "\u672A\u9009\u62E9",
  pet_build_edit_iv_label: "\u4E2A\u4F53\u503C\uFF08\u6863\u4F4D 0-10\uFF09",
  pet_build_edit_skill: "\u6280\u80FD",
  pet_build_edit_no_skills: "\u8BE5\u5F62\u6001\u6682\u65E0\u6280\u80FD\u6570\u636E",
  pet_build_edit_tags: "\u914D\u7F6E\u6807\u7B7E",
  pet_build_edit_saving: "\u4FDD\u5B58\u4E2D\u2026",
  pet_build_edit_update_publish: "\u66F4\u65B0\u53D1\u5E03",
  pet_build_edit_publish: "\u53D1\u5E03\u914D\u7F6E",
  pet_build_edit_save: "\u4FDD\u5B58\u914D\u7F6E",
  pet_build_edit_not_exist: "\u914D\u7F6E\u4E0D\u5B58\u5728\u6216\u5DF2\u5220\u9664\u3002",
  pet_build_edit_back: "\u8FD4\u56DE\u7CBE\u7075\u914D\u7F6E",
  pet_build_edit_iv_count: "\u4E2A\u4F53\u503C\uFF08\u5DF2\u9009 {{selected}} / {{max}}\uFF09",
  pet_build_edit_iv_hint: "\u70B9\u51FB\u9009\u62E9\u6570\u503C\uFF0C\u5DF2\u9009\u9879\u518D\u70B9\u51FB\u53EF\u53D6\u6D88\u3002\u6700\u591A\u540C\u65F6\u9009 3 \u9879\u3002",
  pet_build_edit_iv_share_hint: "\u63D0\u793A\uFF1A\u672C\u5730\u9635\u5BB9\u8BF7\u4F7F\u7528\u771F\u5B9E\u52A0\u70B9\u4EE5\u4FBF\u5BF9\u6218\u8BA1\u7B97\uFF1B\u5206\u4EAB\u5230\u793E\u533A\u65F6\uFF0C\u4E2A\u4F53\u503C\u5C06\u6309\u6240\u9009\u52A0\u70B9\u81EA\u52A8\u52A0\u6EE1\u3002",
  pet_build_edit_iv_max_error: "\u4E2A\u4F53\u503C\u6700\u591A\u53EA\u80FD\u540C\u65F6\u9009\u4E2D 3 \u9879",
  pet_build_edit_bloodline_removed: "\u8840\u8109\u5207\u6362\uFF0C\u5DF2\u81EA\u52A8\u79FB\u9664 {{names}}",
  pet_build_edit_filter_all: "\u5168\u90E8",
  pet_build_edit_filter_base: "\u57FA\u7840",
  pet_build_edit_filter_stone: "\u6280\u80FD\u77F3",
  pet_build_edit_filter_bloodline: "\u8840\u8109",
  pet_build_edit_skill_empty: "\u6682\u65E0\u6280\u80FD",
  pet_build_edit_skill_need_bloodline: "\u8BF7\u5148\u9009\u62E9\u8840\u8109",
  pet_build_edit_slots_full: "\u6280\u80FD\u69FD\u5DF2\u6EE1\uFF0C\u8BF7\u5148\u79FB\u9664\u4E00\u4E2A\u6280\u80FD",
  editor_skill_dup_hint: "\u6B64\u7CBE\u7075\u5BB6\u65CF\u53EF\u91CD\u590D\u643A\u5E26\u300C\u590D\u5199/\u501F\u7528/\u53D6\u5FF5\u300D\u6280\u80FD",
  pet_build_edit_tag_placeholder: "\u8F93\u5165\u81EA\u5B9A\u4E49\u6807\u7B7E",
  pet_build_edit_tag_add: "\u6DFB\u52A0",
  pet_build_edit_save_success: "\u4FDD\u5B58\u6210\u529F",
  pet_build_edit_picker_title: "\u9009\u62E9\u7CBE\u7075",
  pet_build_edit_picker_count: "\u5171 {{count}} \u53EA\u7CBE\u7075",
  pet_build_edit_picker_empty: "\u6CA1\u6709\u5339\u914D\u7684\u7CBE\u7075",
  pet_build_edit_picker_clear_types: "\u6E05\u9664\u5C5E\u6027",
  msg_settings_notify_scope: "\u901A\u77E5\u63D0\u9192\u8303\u56F4",
  msg_settings_reply_mention: "\u56DE\u590D\u4E0E@",
  msg_settings_reply_mention_desc: "\u63A5\u6536\u54EA\u4E9B\u4EBA\u7684\u56DE\u590D\u4E0E@\u63D0\u9192",
  msg_settings_like: "\u6536\u5230\u559C\u6B22",
  msg_settings_like_desc: "\u63A5\u6536\u54EA\u4E9B\u4EBA\u7684\u559C\u6B22\u63D0\u9192",
  msg_settings_new_follower: "\u65B0\u589E\u7C89\u4E1D",
  msg_settings_new_follower_notify: "\u65B0\u589E\u7C89\u4E1D\u63D0\u9192",
  msg_settings_new_follower_notify_desc: "\u662F\u5426\u63A5\u6536\u65B0\u589E\u7C89\u4E1D\u901A\u77E5",
  msg_settings_other_notify: "\u5176\u4ED6\u63D0\u9192",
  msg_settings_official: "\u5B98\u65B9\u6D88\u606F",
  msg_settings_official_desc: "\u63A5\u6536\u7CFB\u7EDF\u901A\u77E5\u4E0E\u5B98\u65B9\u516C\u544A\u63D0\u9192",
  msg_settings_stranger: "\u964C\u751F\u4EBA\u6D88\u606F",
  msg_settings_stranger_desc: "\u63A5\u6536\u672A\u5173\u6CE8\u7528\u6237\u7684\u79C1\u4FE1\u63D0\u9192",
  msg_settings_badge: "\u9996\u9875\u89D2\u6807",
  msg_settings_badge_desc: "App \u9996\u9875\u663E\u793A\u672A\u8BFB\u6D88\u606F\u6570\u5B57\u89D2\u6807",
  msg_settings_smart_filter: "\u667A\u80FD\u62E6\u622A",
  msg_settings_smart_filter_desc: "\u81EA\u52A8\u62E6\u622A\u7591\u4F3C\u9A9A\u6270\u7684\u79C1\u4FE1",
  msg_settings_block_words: "\u5C4F\u853D\u8BCD",
  msg_settings_block_words_list: "\u5C4F\u853D\u8BCD\u5217\u8868",
  msg_settings_block_words_desc: "\u5305\u542B\u8FD9\u4E9B\u8BCD\u7684\u6D88\u606F\u5C06\u4E0D\u63D0\u9192",
  msg_settings_block_word_input: "\u8F93\u5165\u5C4F\u853D\u8BCD",
  anti_harass_short_term: "\u77ED\u671F\u9632\u62A4",
  anti_harass_one_click: "\u4E00\u952E\u9632\u9A9A\u6270",
  anti_harass_duration: "\u9632\u62A4\u65F6\u957F",
  anti_harass_audience: "\u9632\u62A4\u4EBA\u7FA4",
  anti_harass_not_enabled: "\u672A\u5F00\u542F",
  anti_harass_permanent_valid: "\u6C38\u4E45\u6709\u6548",
  anti_harass_expiry_time: "\u5230\u671F\u65F6\u95F4\uFF1A",
  anti_harass_unknown: "\u672A\u77E5",
  anti_harass_long_term: "\u957F\u671F\u9632\u62A4",
  anti_harass_blacklist: "\u9ED1\u540D\u5355\u7BA1\u7406",
  anti_harass_no_blocked: "\u6682\u65E0\u62C9\u9ED1\u7528\u6237",
  anti_harass_block_time: "\u62C9\u9ED1\u65F6\u95F4\uFF1A",
  anti_harass_unblock: "\u53D6\u6D88\u62C9\u9ED1",
  anti_harass_unblock_ok: "\u5DF2\u53D6\u6D88\u62C9\u9ED1",
  anti_harass_unblock_failed: "\u53D6\u6D88\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  feedback_login_required: "\u8BF7\u5148\u767B\u5F55\u540E\u518D\u63D0\u4EA4\u53CD\u9988",
  feedback_submit_section: "\u63D0\u4EA4\u53CD\u9988",
  feedback_my_section: "\u6211\u7684\u53CD\u9988",
  feedback_type: "\u7C7B\u578B",
  feedback_description: "\u63CF\u8FF0",
  feedback_description_placeholder: "\u8BF7\u63CF\u8FF0\u60A8\u9047\u5230\u7684\u95EE\u9898\u6216\u5EFA\u8BAE\uFF08\u53EF\u9644\u622A\u56FE\uFF09",
  feedback_description_required: "\u8BF7\u586B\u5199\u53CD\u9988\u63CF\u8FF0",
  feedback_env_info_hint: "\u63D0\u4EA4\u65F6\u5C06\u81EA\u52A8\u9644\u5E26\u8BBE\u5907\u73AF\u5883\u4FE1\u606F\uFF08\u5E73\u53F0\u3001\u6D4F\u89C8\u5668\u6807\u8BC6\u3001\u5F53\u524D\u9875\u9762\u5730\u5740\uFF09\uFF0C\u5E2E\u52A9\u5F00\u53D1\u8005\u66F4\u5FEB\u5B9A\u4F4D\u95EE\u9898",
  feedback_screenshot_count: "\u622A\u56FE\uFF08{{current}}/{{max}}\uFF0C\u5355\u5F20\u22642MB\uFF09",
  feedback_screenshot_closed: "\u5DF2\u5173\u95ED\u300C\u{1F4F8} \u62CD\u6444\u6E38\u620F\u622A\u56FE\u300D\u4E0A\u4F20\uFF0C\u63D0\u4EA4\u53CD\u9988\u5C06\u4E0D\u9644\u5E26\u622A\u56FE\uFF08\u53EF\u5728\u8BBE\u7F6E\u9875\u91CD\u65B0\u5F00\u542F\uFF09",
  feedback_screenshot_too_many: "\u6700\u591A\u4E0A\u4F205\u5F20\u622A\u56FE",
  feedback_screenshot_too_large: "\u300C{{name}}\u300D\u8D85\u8FC72MB\uFF0C\u5DF2\u8DF3\u8FC7",
  feedback_submit_success: "\u5DF2\u63D0\u4EA4\uFF0C\u611F\u8C22\u60A8\u7684\u53CD\u9988",
  feedback_submit_button: "\u63D0\u4EA4\u53CD\u9988",
  feedback_submit_failed: "\u63D0\u4EA4\u5931\u8D25{{message}}",
  feedback_operation_failed: "\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5{{message}}",
  feedback_load_list_failed: "\u52A0\u8F7D\u53CD\u9988\u5217\u8868\u5931\u8D25{{message}}",
  feedback_loading: "\u52A0\u8F7D\u4E2D\u2026",
  feedback_empty: "\u6682\u65E0\u53CD\u9988\u8BB0\u5F55",
  feedback_resolved: "\u5DF2\u89E3\u51B3",
  tools_hub_search_button: "\u641C\u7D22",
  tools_hub_clear_search: "\u6E05\u9664\u641C\u7D22",
  tools_hub_search_empty: "\u672A\u627E\u5230\u5339\u914D\u7ED3\u679C\uFF0C\u5C1D\u8BD5\u8C03\u6574\u641C\u7D22\u5173\u952E\u8BCD\uFF08\u652F\u6301\u591A\u8BCD\u3001\u62FC\u97F3\uFF09",
  tools_hub_search_failed: "\u641C\u7D22\u5931\u8D25",
  tools_hub_search_failed_hint: "\u6570\u636E\u76EE\u5F55\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u6570\u636E\u5305\u662F\u5426\u5DF2\u6B63\u786E\u5BFC\u5165",
  tools_hub_pets_section: "\u7CBE\u7075\uFF08{{count}}\uFF09",
  tools_hub_pets_section_one: "\u7CBE\u7075\uFF08{{count}}\uFF09",
  tools_hub_pets_section_other: "\u7CBE\u7075\uFF08{{count}}\uFF09",
  tools_hub_traits_section: "\u7279\u6027\uFF08{{count}}\uFF09",
  tools_hub_traits_section_one: "\u7279\u6027\uFF08{{count}}\uFF09",
  tools_hub_traits_section_other: "\u7279\u6027\uFF08{{count}}\uFF09",
  tools_hub_skills_section: "\u6280\u80FD\uFF08{{count}}\uFF09",
  tools_hub_skills_section_one: "\u6280\u80FD\uFF08{{count}}\uFF09",
  tools_hub_skills_section_other: "\u6280\u80FD\uFF08{{count}}\uFF09",
  tools_hub_power: "\u5A01\u529B",
  transmission_title: "\u4F20\u52A8\u6A21\u62DF",
  transmission_select_pet: "\u9009\u62E9\u7CBE\u7075\uFF08\u53EF\u9009\uFF09",
  transmission_all_skills: "\u5168\u90E8\u6280\u80FD\uFF08\u4F20\u52A8\u503C > 0\uFF09",
  transmission_slot: "\u53F7\u4F4D",
  transmission_select_skill: "\u9009\u62E9\u6280\u80FD",
  transmission_no_skills: "\u8BE5\u5206\u7C7B\u4E0B\u65E0\u6280\u80FD",
  transmission_filter_all: "\u5168\u90E8",
  transmission_filter_base: "\u57FA\u7840",
  transmission_filter_stone: "\u6280\u80FD\u77F3",
  transmission_filter_bloodline: "\u8840\u8109",
  transmission_filter_transmission: "\u4F20\u52A8",
  transmission_label: "\u4F20\u52A8",
  transmission_round: "\u56DE\u5408",
  transmission_initial: "\u521D\u59CB",
  transmission_round_n: "\u7B2C {{n}} \u56DE\u5408",
  transmission_hint: "\u9009\u62E9 4 \u4E2A\u6280\u80FD\u540E\u81EA\u52A8\u5C55\u793A\u524D 5 \u4E2A\u81EA\u7136\u56DE\u5408\u7684\u6280\u80FD\u4F4D\u7F6E\u53D8\u5316",
  transmission_pick_pet_hint: "\u70B9\u51FB\u9009\u62E9\u7CBE\u7075\uFF08\u7528\u4E8E\u8FC7\u6EE4\u6280\u80FD\u6C60\uFF09",
  transmission_no_pet_match: "\u672A\u627E\u5230\u5339\u914D\u7CBE\u7075",
  transmission_slots_title: "\u6280\u80FD\u9009\u62E9\uFF08\u70B9\u51FB\u9009\u62E9\uFF0C\u62D6\u52A8\u6392\u5E8F\uFF09",
  transmission_no_transmission: "\u65E0\u4F20\u52A8",
  transmission_summary_with: "\u5F53\u524D\u7EC4\u5408\u542B\u4F20\u52A8\u6280\u80FD\uFF0C\u9009\u62E9 4 \u4E2A\u6280\u80FD\u540E\u81EA\u52A8\u6A21\u62DF",
  transmission_summary_without: "\u5F53\u524D\u6280\u80FD\u5747\u65E0\u4F20\u52A8\u503C\uFF0C\u4F4D\u7F6E\u4E0D\u4F1A\u53D8\u5316",
  transmission_principle_tooltip: "\u4F20\u52A8\u673A\u5236\u8BF4\u660E",
  transmission_principle_title: "\u4F20\u52A8\u8BA1\u7B97\u539F\u7406",
  transmission_principle_rules_title: "\u6838\u5FC3\u89C4\u5219\uFF1A",
  transmission_principle_rules: "1. \u6BCF\u56DE\u5408\u5F00\u59CB\u65F6\uFF0C\u4F20\u52A8\u503C\u91CD\u7F6E\u4E3A\u521D\u59CB\u503C\uFF08\u4F20\u52A8\u662F\u6280\u80FD\u56FA\u6709\u5C5E\u6027\uFF09\n2. \u56DE\u5408\u5F00\u59CB\u524D\u5B8C\u6574\u6267\u884C\u4E00\u6B21\u4F20\u52A8\uFF1A\u6700\u5DE6\u4FA7\u4F20\u52A8\u5757\u53CD\u590D\u4E0B\u79FB 1 \u683C\uFF0C\u76F4\u5230\u4F20\u52A8\u503C\u8017\u5C3D\n3. \u76F8\u90BB\u7684\u4F20\u52A8\u6280\u80FD\u89C6\u4E3A\u4E00\u4E2A\u6574\u4F53\u5757\u8FDB\u884C\u79FB\u52A8\n4. \u4F20\u52A8\u5757\u53EA\u80FD\u4E0E\u4F20\u52A8\u503C\u4E3A 0 \u7684\u6280\u80FD\u4EA4\u6362\u4F4D\u7F6E\n5. \u4F4D\u7F6E\u8DE8\u56DE\u5408\u6EDA\u52A8\u7EE7\u627F\uFF08\u4E0B\u4E00\u56DE\u5408\u4ECE\u4E0A\u4E00\u56DE\u5408\u4F20\u52A8\u540E\u7684\u4F4D\u7F6E\u5F00\u59CB\uFF09\n6. \u7CBE\u7075\u7279\u6027\u53EF\u80FD\u7ED9\u7279\u5B9A\u4F4D\u7F6E\u7684\u6280\u80FD\u989D\u5916\u589E\u52A0\u4F20\u52A8\u6B21\u6570",
  transmission_principle_example_title: "\u793A\u4F8B\uFF1A",
  transmission_principle_example: "A1 B1 C0 D0\uFF08A \u548C B \u5404\u6709\u4F20\u52A8 1\uFF09\n\u2192 \u56DE\u5408 1\uFF1AA \u548C B \u5F62\u6210\u4F20\u52A8\u5757\u4E0B\u79FB 1 \u683C \u2192 C0 A1 B1 D0\n\u2192 \u56DE\u5408 2\uFF1A\u4F20\u52A8\u5757\u518D\u4E0B\u79FB 1 \u683C \u2192 C0 D0 A1 B1\n\nA2 B0 C0 D0\uFF08A \u6709\u4F20\u52A8 2\uFF09\n\u2192 \u56DE\u5408 1\uFF1AA \u5B8C\u6574\u4E0B\u79FB 2 \u683C \u2192 B0 C0 A2 D0\n\u2192 \u56DE\u5408 2\uFF1AA \u7EE7\u7EED\u4E0B\u79FB\u5E76\u73AF\u7ED5\u56DE 1 \u53F7\u4F4D \u2192 A2 C0 D0 B0",
  transmission_principle_sources_title: "\u53C2\u8003\u6765\u6E90\uFF1A",
  transmission_principle_sources: "\u2022 TapTap \u653B\u7565\u300C\u4E00\u671F\u5B66\u4F1A\u673A\u68B0\u8F6C\u52A8\u539F\u7406\u300D\n\u2022 rocopvp.tzrain.wiki/transmission",
  transmission_position_table: "\u4F4D\u7F6E\u53D8\u5316\u8868\u683C",
  transmission_stable_hint: "\u7B2C {{n}} \u56DE\u5408\u540E\u4F4D\u7F6E\u4E0D\u518D\u53D8\u5316",
  transmission_no_change: "\u4F4D\u7F6E\u4E0D\u4F1A\u53D8\u5316",
  transmission_load_failed_skills: "\u6280\u80FD\u6570\u636E\u52A0\u8F7D\u5931\u8D25",
  transmission_load_failed_pets: "\u7CBE\u7075\u6570\u636E\u52A0\u8F7D\u5931\u8D25",
  transmission_jump: "\u524D\u5F80\u4F20\u52A8\u6A21\u62DF",
  transmission_back_to: "\u8FD4\u56DE{{page}}",
  transmission_back: "\u8FD4\u56DE\u4E0A\u4E00\u9875",
  pet_build_detail_loading: "\u52A0\u8F7D\u4E2D\u2026",
  pet_build_detail_back: "\u8FD4\u56DE\u7CBE\u7075\u914D\u7F6E",
  pet_build_detail_shared: "\u5DF2\u5206\u4EAB",
  pet_build_detail_share: "\u5206\u4EAB",
  pet_build_detail_link_copied: "\u94FE\u63A5\u5DF2\u590D\u5236\uFF0C\u53BB\u5206\u4EAB\u7ED9\u670B\u53CB\u5427",
  pet_build_detail_edit: "\u7F16\u8F91",
  pet_build_detail_nature: "\u6027\u683C",
  pet_build_detail_not_selected: "\u672A\u9009\u62E9",
  pet_build_detail_skill_short: "\u6280",
  pet_build_detail_no_skills: "\u65E0\u6280\u80FD",
  pet_build_detail_description: "\u63CF\u8FF0",
  pet_build_detail_not_found: "\u914D\u7F6E\u4E0D\u5B58\u5728\u6216\u5DF2\u5220\u9664\u3002",
  pet_build_detail_author_post: "\u4F5C\u8005\u6295\u7A3F",
  pet_build_detail_view_author: "\u67E5\u770B\u4F5C\u8005\u4E3B\u9875 \u203A",
  pet_build_detail_unknown_user: "\u672A\u77E5\u7528\u6237",
  pet_build_detail_delete: "\u5220\u9664",
  pet_build_detail_liked: "\u5DF2\u8D5E \u{1F44D}",
  pet_build_detail_like: "\u{1F44D} \u8D5E",
  pet_build_detail_disliked: "\u5DF2\u8E29 \u{1F44E}",
  pet_build_detail_dislike: "\u{1F44E} \u8E29",
  pet_build_detail_withdraw: "\u64A4\u56DE\u6295\u7A3F",
  pet_build_detail_copied: "\u5DF2\u590D\u5236 \u2713",
  pet_build_detail_copy: "\u590D\u5236\u914D\u7F6E",
  pet_build_detail_comment: "\u8BC4\u8BBA",
  pet_build_detail_comment_placeholder: "\u5199\u4E0B\u4F60\u7684\u8BC4\u8BBA\u2026",
  pet_build_detail_comment_sending: "\u53D1\u9001\u4E2D\u2026",
  pet_build_detail_comment_button: "\u8BC4\u8BBA",
  pet_build_detail_comments_empty: "\u6682\u65E0\u8BC4\u8BBA\uFF0C\u6765\u62A2\u6C99\u53D1\u5427",
  pet_build_detail_comments_load_failed: "\u8BC4\u8BBA\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  pet_build_detail_interact_login_confirm: "\u4E92\u52A8\u9700\u8981\u767B\u5F55\u8D26\u53F7\u3002\u70B9\u51FB\u300C\u786E\u5B9A\u300D\u524D\u5F80\u767B\u5F55\u3002",
  pet_build_detail_operation_failed: "\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  pet_build_detail_copy_failed: "\u590D\u5236\u5931\u8D25\uFF0C\u8BF7\u624B\u52A8\u590D\u5236",
  pet_build_detail_withdraw_confirm: "\u786E\u5B9A\u64A4\u56DE\u8BE5\u6295\u7A3F\u5417\uFF1F\u64A4\u56DE\u540E\u5E7F\u573A\u4E0D\u518D\u5C55\u793A\u3002",
  pet_build_detail_load_failed: "\u52A0\u8F7D\u5931\u8D25",
  pet_build_detail_load_failed_sub: "\u7F51\u7EDC\u5F02\u5E38\u6216\u670D\u52A1\u7AEF\u4E0D\u53EF\u8FBE\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  pet_build_detail_retry: "\u91CD\u8BD5",
  pet_build_detail_not_found_sub: "\u8BE5\u6295\u7A3F\u53EF\u80FD\u5DF2\u88AB\u4F5C\u8005\u64A4\u56DE",
  pet_build_detail_iv_label: "\u4E2A\u4F53\u52A0\u70B9",
  pet_build_detail_bloodline_label: "\u8840\u8109",
  pet_build_detail_ball_label: "\u5495\u565C\u7403",
  pet_build_detail_report: "\u4E3E\u62A5",
  pet_build_detail_report_todo: "\u4E3E\u62A5\u529F\u80FD\u6682\u672A\u5F00\u653E",
  pet_build_detail_more_actions: "\u66F4\u591A\u64CD\u4F5C",
  pet_build_list_no_skills: "\u672A\u914D\u7F6E\u6280\u80FD",
  pet_build_list_count: "\u5171 {{count}} \u4E2A\u914D\u7F6E",
  pet_build_list_count_one: "\u5171 {{count}} \u4E2A\u914D\u7F6E",
  pet_build_list_count_other: "\u5171 {{count}} \u4E2A\u914D\u7F6E",
  pet_build_list_count_filtered: "\u5171 {{count}} \u4E2A\u914D\u7F6E\uFF08\u5171 {{total}} \u4E2A\uFF09",
  pet_build_list_count_filtered_one: "\u5171 {{count}} \u4E2A\u914D\u7F6E\uFF08\u5171 {{total}} \u4E2A\uFF09",
  pet_build_list_count_filtered_other: "\u5171 {{count}} \u4E2A\u914D\u7F6E\uFF08\u5171 {{total}} \u4E2A\uFF09",
  pet_build_list_clear_filter: "\u6E05\u9664\u7B5B\u9009",
  pet_build_list_delete_title: "\u5220\u9664\u914D\u7F6E",
  pet_build_list_delete_confirm: "\u786E\u5B9A\u5220\u9664\u300C{{name}}\u300D\u7684\u914D\u7F6E\u5417\uFF1F",
  pet_build_list_sync_title: "\u7CBE\u7075\u914D\u7F6E\u4E91\u540C\u6B65",
  pet_build_list_sync_login_confirm: "\u7CBE\u7075\u914D\u7F6E\u4E91\u540C\u6B65\u9700\u8981\u767B\u5F55\u8D26\u53F7\u3002\u70B9\u51FB\u300C\u786E\u5B9A\u300D\u524D\u5F80\u767B\u5F55\u3002",
  pet_build_list_sync_restore_title: "\u4ECE\u4E91\u7AEF\u6062\u590D",
  pet_build_detail_title: "\u914D\u7F6E\u8BE6\u60C5",
  pet_build_edit_title: "\u7F16\u8F91\u914D\u7F6E",
  pet_build_list_title: "\u7CBE\u7075\u914D\u7F6E",
  pet_build_list_sync_restore_confirm: "\u4ECE\u4E91\u7AEF\u6062\u590D\u4F1A\u7528\u4E91\u7AEF\u914D\u7F6E\u8986\u76D6\u672C\u5730\u5168\u90E8\u7CBE\u7075\u914D\u7F6E\uFF08\u672C\u5730\u672A\u540C\u6B65\u7684\u4FEE\u6539\u5C06\u4E22\u5931\uFF09\u3002\u786E\u5B9A\u7EE7\u7EED\uFF1F",
  pet_build_detail_withdraw_success: "\u64A4\u56DE\u6210\u529F",
  pet_build_detail_withdraw_failed: "\u64A4\u56DE\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  pet_build_detail_comment_login_confirm: "\u8BC4\u8BBA\u9700\u8981\u767B\u5F55\u8D26\u53F7\u3002\u70B9\u51FB\u300C\u786E\u5B9A\u300D\u524D\u5F80\u767B\u5F55\u3002",
  pet_build_detail_comment_failed: "\u8BC4\u8BBA\u53D1\u9001\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  pet_build_detail_delete_comment_confirm: "\u786E\u5B9A\u5220\u9664\u8FD9\u6761\u8BC4\u8BBA\u5417\uFF1F",
  pet_build_detail_delete_comment_failed: "\u5220\u9664\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  pet_build_detail_block: "\u62C9\u9ED1",
  pet_build_detail_block_confirm: "\u62C9\u9ED1 {{name}} \u540E\uFF0C\u5BF9\u65B9\u53D1\u5E03\u7684\u914D\u7F6E\u5C06\u4E0D\u518D\u51FA\u73B0\u5728\u5E7F\u573A\u3002\n\n\u786E\u5B9A\u8981\u62C9\u9ED1\u8BE5\u7528\u6237\u5417\uFF1F",
  pet_build_detail_block_ok: "\u5DF2\u62C9\u9ED1\u8BE5\u7528\u6237",
  battle_list_title: "\u5BF9\u5C40\u5386\u53F2",
  battle_list_search_placeholder: "\u641C\u7D22\u5BF9\u5C40\u2026",
  battle_list_filter_all: "\u5168\u90E8",
  battle_list_filter_win: "\u80DC\u5229",
  battle_list_filter_loss: "\u5931\u8D25",
  battle_list_result_win: "\u80DC\u5229",
  battle_list_result_loss: "\u5931\u8D25",
  battle_list_result_draw: "\u5E73\u5C40",
  battle_list_empty: "\u6682\u65E0\u5BF9\u5C40\u8BB0\u5F55",
  battle_list_empty_hint: "\u5B8C\u6210\u4E00\u573A\u5BF9\u6218\u540E\u8FD9\u91CC\u4F1A\u663E\u793A\u8BB0\u5F55",
  battle_list_no_match: "\u672A\u627E\u5230\u5339\u914D\u7684\u5BF9\u5C40",
  battle_list_no_match_hint: "\u5C1D\u8BD5\u8C03\u6574\u641C\u7D22\u6216\u7B5B\u9009\u6761\u4EF6",
  battle_list_turns_format: "{{turns}} \u56DE\u5408 \xB7 {{time}}",
  battle_list_filter_draw: "\u5E73\u5C40",
  battle_list_count_format: "\u5171 {{count}} \u4E2A\uFF08\u5171 {{total}} \u4E2A\uFF09",
  battle_list_count_format_one: "\u5171 {{count}} \u4E2A\uFF08\u5171 {{total}} \u4E2A\uFF09",
  battle_list_count_format_other: "\u5171 {{count}} \u4E2A\uFF08\u5171 {{total}} \u4E2A\uFF09",
  battle_list_count_simple: "\u5171 {{count}} \u4E2A",
  battle_list_count_simple_one: "\u5171 {{count}} \u4E2A",
  battle_list_count_simple_other: "\u5171 {{count}} \u4E2A",
  battle_list_clear_filter: "\u6E05\u9664\u7B5B\u9009",
  battle_list_local_sim: "\u672C\u5730\u6A21\u62DF",
  battle_login_required: "\u5728\u7EBF\u5BF9\u6218\u9700\u8981\u767B\u5F55\u8D26\u53F7\u540E\u624D\u80FD\u4F7F\u7528",
  version_mismatch_title: "\u7248\u672C\u4E0D\u4E00\u81F4",
  version_mismatch_web_desc: "\u68C0\u6D4B\u5230\u65B0\u7248\u672C\uFF0C\u8BF7\u66F4\u65B0\u540E\u518D\u5F00\u59CB\u5728\u7EBF\u5BF9\u6218\u3002",
  version_mismatch_go_update: "\u53BB\u66F4\u65B0",
  data_hub_title: "\u6570\u636E",
  data_hub_tab_pets: "\u7CBE\u7075",
  data_hub_tab_teams: "\u9635\u5BB9",
  data_hub_subtab_tier: "\u68AF\u5EA6",
  data_hub_subtab_usage: "\u80DC\u7387&\u4F7F\u7528\u7387",
  data_hub_subtab_evaluation: "\u7EFC\u5408\u8BC4\u4EF7",
  data_hub_range_season: "\u8D5B\u5B63",
  data_hub_range_7d: "7\u5929",
  data_hub_range_30d: "1\u4E2A\u6708",
  data_hub_season_current: "\u5F53\u524D\u8D5B\u5B63",
  data_hub_season_active: "\uFF08\u6D3B\u8DC3\uFF09",
  data_hub_season_load_failed: "\u8D5B\u5B63\u52A0\u8F7D\u5931\u8D25",
  data_hub_loading: "\u52A0\u8F7D\u4E2D\u2026",
  data_hub_empty: "\u6682\u65E0\u6570\u636E",
  data_hub_empty_hint: "\u5BF9\u5C40\u6570\u636E\u4E0A\u4F20\u540E\u8FD9\u91CC\u4F1A\u663E\u793A\u7EDF\u8BA1",
  data_hub_load_failed: "\u6570\u636E\u52A0\u8F7D\u5931\u8D25",
  data_hub_header_rank: "\u6392\u540D",
  data_hub_header_pet: "\u7CBE\u7075",
  data_hub_header_winrate: "\u80DC\u7387",
  data_hub_header_usage: "\u4F7F\u7528\u7387",
  data_hub_tier_count: "{{count}} \u53EA",
  data_hub_tier_count_one: "{{count}} \u53EA",
  data_hub_tier_count_other: "{{count}} \u53EA",
  data_hub_team_tier_count: "{{count}} \u5957",
  data_hub_team_tier_count_one: "{{count}} \u5957",
  data_hub_team_tier_count_other: "{{count}} \u5957",
  data_hub_tier_percentile_t0: "\u524D 10%",
  data_hub_tier_percentile_t1: "10%-25%",
  data_hub_tier_percentile_t2: "25%-50%",
  data_hub_tier_percentile_t3: "50%-100%",
  data_hub_smoothed_winrate: "\u5E73\u6ED1{{smoothed}}% \u539F{{raw}}%",
  data_hub_usage_count: "{{count}}\u6B21",
  data_hub_usage_count_one: "{{count}}\u6B21",
  data_hub_usage_count_other: "{{count}}\u6B21",
  data_hub_usage_share_note: "\u542B\u5206\u4EAB{{num}}",
  data_hub_insufficient_sample: "\u6837\u672C\u4E0D\u8DB3",
  plaza_lineup_search_hint: "\u641C\u7D22\u6807\u9898 / \u7CBE\u7075\u540D\u79F0 / \u63CF\u8FF0",
  plaza_lineup_sort_latest: "\u6700\u65B0",
  plaza_lineup_sort_popular: "\u70ED\u95E8",
  plaza_lineup_loading: "\u52A0\u8F7D\u4E2D\u2026",
  plaza_lineup_load_error: "\u9635\u5BB9\u5E7F\u573A\u52A0\u8F7D\u5931\u8D25",
  plaza_lineup_retry: "\u91CD\u8BD5",
  plaza_lineup_empty: "\u6682\u65E0\u5206\u4EAB\u9635\u5BB9",
  plaza_lineup_empty_hint: "\u53D1\u5E03\u9635\u5BB9\u540E\uFF0C\u5176\u4ED6\u73A9\u5BB6\u53EF\u5728\u8FD9\u91CC\u770B\u5230",
  plaza_lineup_load_more: "\u52A0\u8F7D\u66F4\u591A\uFF08\u5DF2\u52A0\u8F7D {{count}} \u6761\uFF09",
  plaza_lineup_default_author: "\u73A9\u5BB6",
  plaza_lineup_sort_common: "\u5E38\u89C1",
  plaza_lineup_search_disabled_hint: "\u5E38\u89C1\u6A21\u5F0F\u4E0B\u4E0D\u652F\u6301\u641C\u7D22",
  plaza_common_empty: "\u6682\u65E0\u5E38\u89C1\u9635\u5BB9",
  plaza_common_empty_hint: "\u73A9\u5BB6\u901A\u8FC7\u6218\u6597\u52A9\u624B\u5339\u914D\u9635\u5BB9\u540E\uFF0C\u70ED\u95E8\u6A21\u677F\u4F1A\u5C55\u793A\u5728\u8FD9\u91CC",
  plaza_common_usage: "\u4F7F\u7528\u6570",
  plaza_common_likes: "\u70B9\u8D5E\u6570",
  plaza_lineup_view_original: "\u67E5\u770B\u539F\u9635\u5BB9",
  plaza_common_related_empty: "\u6682\u65E0\u5173\u8054\u5206\u4EAB\u9635\u5BB9",
  plaza_common_time_range: "\u65F6\u95F4\u8303\u56F4",
  plaza_common_time_season: "\u8D5B\u5B63",
  plaza_common_time_7d: "7\u5929",
  plaza_common_time_30d: "1\u4E2A\u6708",
  plaza_common_season_current: "\u5F53\u524D\u8D5B\u5B63",
  plaza_detail_back: "\u8FD4\u56DE\u9635\u5BB9\u5E7F\u573A",
  lineup_detail_title: "\u9635\u5BB9\u8BE6\u60C5",
  lineup_plaza_title: "\u9635\u5BB9\u5E7F\u573A",
  plaza_detail_view_author: "\u67E5\u770B\u4F5C\u8005\u4E3B\u9875 \u203A",
  plaza_detail_share: "\u5206\u4EAB",
  plaza_detail_share_no_data: "\u65E0\u6CD5\u751F\u6210\u5206\u4EAB\u56FE\uFF1A\u672C\u5730\u7F3A\u5C11\u8BE5\u9635\u5BB9\u7684\u7CBE\u7075\u6570\u636E",
  plaza_detail_coverage_title: "\u6253\u51FB\u9762\u8986\u76D6",
  plaza_detail_coverage_covered: "\u5DF2\u8986\u76D6",
  plaza_detail_coverage_uncovered: "\u672A\u8986\u76D6",
  plaza_detail_coverage_advantage: "\u4F18\u52BF\u5BF9\u6297",
  plaza_detail_coverage_disadvantage: "\u52A3\u52BF\u5BF9\u6297",
  plaza_detail_analysis_title: "\u9635\u5BB9\u5206\u6790",
  plaza_detail_edit: "\u7F16\u8F91",
  plaza_detail_edit_no_data: "\u65E0\u6CD5\u7F16\u8F91\uFF1A\u672C\u5730\u7F3A\u5C11\u8BE5\u9635\u5BB9\u7684\u7CBE\u7075\u6570\u636E",
  plaza_detail_unshare: "\u53D6\u6D88\u5206\u4EAB",
  plaza_detail_unshare_confirm: "\u53D6\u6D88\u5206\u4EAB\u540E\uFF0C\u5E7F\u573A\u5C06\u4E0D\u518D\u5C55\u793A\u6B64\u9635\u5BB9\u3002\n\u672C\u5730\u9635\u5BB9\u914D\u7F6E\u4E0D\u4F1A\u88AB\u5220\u9664\u3002\n\n\u786E\u5B9A\u8981\u53D6\u6D88\u5206\u4EAB\u5417\uFF1F",
  plaza_detail_unshare_done: "\u5DF2\u53D6\u6D88\u5206\u4EAB",
  plaza_detail_unshare_failed: "\u53D6\u6D88\u5206\u4EAB\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  plaza_detail_team_members: "\u961F\u4F0D\u6210\u5458",
  plaza_detail_no_members: "\u6682\u65E0\u6210\u5458\u6570\u636E",
  plaza_detail_like: "\u{1F44D} \u8D5E",
  plaza_detail_liked: "\u5DF2\u8D5E \u{1F44D}",
  plaza_detail_dislike: "\u{1F44E} \u8E29",
  plaza_detail_disliked: "\u5DF2\u8E29 \u{1F44E}",
  plaza_detail_copy: "\u590D\u5236\u9635\u5BB9",
  plaza_detail_copied: "\u5DF2\u590D\u5236 \u2713",
  plaza_detail_comment_section: "\u8BC4\u8BBA",
  plaza_detail_comment_placeholder: "\u5199\u4E0B\u4F60\u7684\u8BC4\u8BBA\u2026",
  plaza_detail_comment_send: "\u8BC4\u8BBA",
  plaza_detail_comment_sending: "\u53D1\u9001\u4E2D\u2026",
  plaza_detail_comments_empty: "\u6682\u65E0\u8BC4\u8BBA\uFF0C\u6765\u62A2\u6C99\u53D1\u5427",
  plaza_detail_lineup_not_found: "\u9635\u5BB9\u4E0D\u5B58\u5728",
  plaza_detail_lineup_load_failed: "\u9635\u5BB9\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5",
  plaza_detail_retry: "\u91CD\u8BD5",
  plaza_detail_confirm_delete_comment: "\u786E\u5B9A\u5220\u9664\u8FD9\u6761\u8BC4\u8BBA\u5417\uFF1F",
  plaza_detail_delete: "\u5220\u9664",
  plaza_detail_operation_failed: "\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  plaza_detail_copy_failed: "\u590D\u5236\u5931\u8D25\uFF0C\u8BF7\u624B\u52A8\u590D\u5236",
  plaza_detail_comment_failed: "\u8BC4\u8BBA\u53D1\u9001\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  plaza_detail_delete_failed: "\u5220\u9664\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  plaza_detail_block: "\u62C9\u9ED1",
  plaza_detail_block_confirm: "\u62C9\u9ED1 {{name}} \u540E\uFF0C\u5BF9\u65B9\u53D1\u5E03\u7684\u9635\u5BB9\u5C06\u4E0D\u518D\u51FA\u73B0\u5728\u5E7F\u573A\u3002\n\n\u786E\u5B9A\u8981\u62C9\u9ED1\u8BE5\u7528\u6237\u5417\uFF1F",
  plaza_detail_block_ok: "\u5DF2\u62C9\u9ED1\u8BE5\u7528\u6237",
  plaza_lineup_pull_hint: "\u4E0B\u62C9\u5237\u65B0",
  plaza_lineup_release_hint: "\u677E\u624B\u5237\u65B0",
  plaza_detail_comment_load_failed: "\u8BC4\u8BBA\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  plaza_detail_report_todo: "\u4E3E\u62A5\u529F\u80FD\u5F00\u53D1\u4E2D\uFF0C\u656C\u8BF7\u671F\u5F85",
  plaza_detail_report: "\u4E3E\u62A5",
  plaza_detail_bloodline_leader: "\u9996\u9886\u8840\u8109",
  plaza_detail_bloodline_element_format: "\u7CFB\u522B \xB7 {{name}}",
  plaza_detail_replies_count_format: "\u5171 {{num}} \u6761\u56DE\u590D",
  self_battle_replay_prev: "\u23EE \u4E0A\u4E00\u6B65",
  self_battle_replay_pause: "\u23F8 \u6682\u505C",
  self_battle_replay_play: "\u25B6 \u5B8C\u6574\u56DE\u653E",
  self_battle_replay_next: "\u23ED \u4E0B\u4E00\u6B65",
  self_battle_replay_banner_text: "\u56DE\u653E\u6A21\u5F0F \xB7 \u5F53\u524D\u67E5\u770B\u672C\u5C40\u5DF2\u8FDB\u884C\u7684\u64CD\u4F5C\uFF0C\u9000\u51FA\u540E\u53EF\u7EE7\u7EED\u5BF9\u6218",
  self_battle_replay_exit: "\u9000\u51FA\u56DE\u653E",
  comment_report_confirm: "\u786E\u5B9A\u4E3E\u62A5\u8FD9\u6761\u8BC4\u8BBA\u5417\uFF1F",
  comment_report_reason_prompt: "\u8BF7\u8F93\u5165\u4E3E\u62A5\u7406\u7531\uFF1A",
  comment_report_success: "\u4E3E\u62A5\u5DF2\u63D0\u4EA4\uFF0C\u611F\u8C22\u53CD\u9988",
  comment_report_failed: "\u4E3E\u62A5\u63D0\u4EA4\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  plaza_detail_copy_degraded: "\u672C\u5730\u7F3A\u5C11\u7CBE\u7075\u6570\u636E\uFF0C\u5DF2\u590D\u5236\u7B80\u5316\u9635\u5BB9\u7801\uFF08\u4E0D\u53EF\u6E38\u620F\u5185\u5BFC\u5165\uFF09",
  local_ai_battle_skill_power: "\u5A01:{{power}}",
  local_ai_battle_switch_title: "\u9009\u62E9\u66FF\u6362\u7CBE\u7075",
  local_ai_battle_switch_fainted: "\u9635\u4EA1",
  local_ai_battle_switch_left: "\u8131\u79BB\u6218\u573A",
  local_ai_battle_switch_prompt: "{{name}} {{reason}}\uFF0C\u8BF7\u9009\u62E9\u66FF\u6362\u7CBE\u7075",
  local_ai_battle_no_switch_available: "\u65E0\u53EF\u6362\u7CBE\u7075",
  local_ai_battle_reselect_title: "\u91CD\u65B0\u9009\u62E9\u6280\u80FD",
  local_ai_battle_reselect_hint: "\u9996\u9886\u5316\u83B7\u5F97\u989D\u5916\u6280\u80FD\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u672C\u56DE\u5408\u8981\u4F7F\u7528\u7684\u6280\u80FD",
  local_ai_battle_reselect_skill_missing: "\u6280\u80FD\u6570\u636E\u7F3A\u5931",
  local_ai_battle_reselect_new_skill: "\u65B0\u6280\u80FD",
  local_ai_battle_ai_title: "AI \u5EFA\u8BAE",
  local_ai_battle_ai_no_suggestion: "\u5F15\u64CE\u6682\u672A\u7ED9\u51FA\u5EFA\u8BAE\uFF08\u65E0\u53EF\u5408\u6CD5\u52A8\u4F5C\uFF09",
  local_ai_battle_opponent_roster: "AI",
  local_ai_battle_player_roster: "\u6211\u65B9",
  local_ai_battle_toggle_skill: "\u6280\u80FD",
  local_ai_battle_toggle_switch: "\u6362\u4EBA",
  local_ai_battle_skill_cost: "\u8017:{{cost}}",
  calculator_form_label: "\u5F62\u6001",
  calculator_bloodline_label: "\u8840\u8109",
  calculator_skill_slot_number: "\u6280\u80FD{{index}}",
  calculator_team_saved: "\u5DF2\u4FDD\u5B58\u961F\u4F0D\u300C{{name}}\u300D\uFF08{{count}} \u53EA\uFF09",
  calculator_team_saved_one: "\u5DF2\u4FDD\u5B58\u961F\u4F0D\u300C{{name}}\u300D\uFF08{{count}} \u53EA\uFF09",
  calculator_team_saved_other: "\u5DF2\u4FDD\u5B58\u961F\u4F0D\u300C{{name}}\u300D\uFF08{{count}} \u53EA\uFF09",
  calculator_label_physical: "\u7269",
  calculator_label_magical: "\u9B54",
  calculator_starfall_on_target: "\u8EAB\u4E0A\u7684",
  calculator_starfall_name: "\u661F\u9668",
  team_edit_position_origin: "\u9AD8\u653B\u79CD\u65CF\u503C\uFF08\u524D 30% \u6863\uFF09\u6216\u643A\u5E26\u5E94\u5BF9\u72B6\u6001/\u5370\u8BB0/\u5F00\u5929\u6C14/\u4E0A buff \u6280\u80FD",
  team_edit_position_terminal: "\u7269\u79CD\u540D\u5355\u786C\u5339\u914D\uFF0813 \u79CD\u4F9D\u8D56\u961F\u53CB\u5EFA\u7ACB\u4F18\u52BF\u7684\u6536\u5C3E\u6838\u5FC3\uFF09",
  team_edit_position_intercept: "\u643A\u5E26\u5F3A\u5316\u6D88\u9664/\u9632\u5FA1\u6280\u80FD\u4E14\u9AD8\u8010\u4E45",
  team_edit_position_transfer: "\u643A\u5E26\u9000\u573A\uFF08\u8131\u79BB/\u8FC5\u6377/\u63A9\u62A4\u7B49\uFF09\u6216\u5148\u624B\u6280\u80FD",
  team_edit_position_support: "\u589E\u76CA\u6280\u80FD+\u51FB\u9F13\u4F20\u82B1/\u6D01\u7656\uFF0C\u6216\u6625\u82B1\u5154/\u52A0\u5927\u529F\u7387\u56DE\u80FD",
  team_edit_position_joint_attack: "\u8865\u5145\u7EC8\u7AEF\u672A\u8986\u76D6\u7684\u514B\u5236\u9762\uFF08\u975E\u7EC8\u7AEF\u7CBE\u7075\uFF09",
  team_edit_position_joint_defense: "\u8865\u5145\u62E6\u622A\u672A\u8986\u76D6\u7684\u62B5\u6297\u9762\uFF08\u975E\u62E6\u622A\u7CBE\u7075\uFF09",
  team_edit_position_clear_mark: "\u643A\u5E26\u6E05\u5370\u8BB0\u6280\u80FD\uFF08\u503E\u6CFB/\u711A\u70E7\u70D9\u5370/\u98DF\u8150\u7B49\uFF09",
  team_edit_position_clear_mark_label: "\u503E\u6CFB",
  team_edit_auto_removed_skills: "\u5DF2\u7ECF\u81EA\u52A8\u79FB\u9664{{names}}",
  team_edit_auto_switched_bloodline: "\u5DF2\u81EA\u52A8\u5207\u6362\u4E3A{{type}}\u8840\u8109",
  team_edit_auto_name: "\u961F\u4F0D{{n}}",
  team_edit_rec_nature_physical: "\u56FA\u6267 \u7269\u653B+ \u9B54\u653B-",
  team_edit_rec_nature_magical: "\u806A\u660E \u9B54\u653B+ \u7269\u653B-",
  team_edit_rec_nature_mixed: "\u56FA\u6267 \u7269\u653B+ \u9B54\u653B-",
  team_edit_rec_nature_none: "\u5766\u7387 \u7269\u9632+ \u9B54\u653B-",
  team_edit_leader_format: "\u9996\u9886 \xB7 {{name}}",
  team_edit_import_with_warnings: "\u5BFC\u5165\u5B8C\u6210\uFF08\u6709\u8B66\u544A\uFF09\uFF1A{{warnings}}",
  team_edit_no_skill_confirm: "{{names}}\u672A\u643A\u5E26\u4EFB\u4F55\u6280\u80FD\uFF0C\u662F\u5426\u4FDD\u5B58",
  team_edit_publish: "\u53D1\u5E03",
  team_edit_saved: "\u4FDD\u5B58\u6210\u529F",
  team_edit_create: "\u521B\u5EFA",
  team_edit_saving: "\u4FDD\u5B58\u4E2D\u2026",
  team_edit_magic_label: "\u5171\u9E23",
  team_edit_magic_none: "\u4E0D\u643A\u5E26",
  team_edit_desc_expand: "\u5C55\u5F00\u7F16\u8F91",
  team_edit_desc_editor_title: "\u7F16\u8F91\u63CF\u8FF0",
  team_edit_desc_edit: "\u7F16\u8F91",
  team_edit_desc_preview: "\u9884\u89C8",
  team_edit_done: "\u5B8C\u6210",
  team_edit_validation_no: "\u5426",
  team_edit_validation_yes_save: "\u662F\uFF0C\u4FDD\u5B58",
  team_edit_import_preview_title: "\u5BFC\u5165\u9635\u5BB9\u7801",
  team_edit_import_preview_body: "\u5DF2\u8BC6\u522B\u5230\u526A\u8D34\u677F\u4E2D\u7684\u9635\u5BB9\u7801\uFF0C\u5C06\u66FF\u6362\u5F53\u524D\u9635\u5BB9\u3002",
  team_edit_import_pet_count: "\u7CBE\u7075\u6570\u91CF\uFF1A{{count}}",
  team_edit_import_random_count: "\u968F\u673A\u7CBE\u7075\u4F4D\uFF1A{{count}}",
  team_edit_import_magic: "\u5171\u9E23\u9B54\u6CD5\uFF1A{{name}}",
  team_edit_import_hint: "\u63D0\u793A\uFF1A\u82E5\u7CBE\u7075\u4F7F\u7528\u9053\u5177\u4FEE\u6539\u4E86\u6027\u683C\u589E\u76CA\uFF0C\u5B9E\u9645\u5BFC\u5165\u548C\u6E38\u620F\u5185\u53EF\u80FD\u4F1A\u6709\u51FA\u5165",
  team_edit_import_confirm: "\u786E\u8BA4\u5BFC\u5165",
  team_edit_import_success: "\u6210\u529F\u5BFC\u5165 {{count}} \u53EA\u7CBE\u7075",
  team_edit_publish_confirm_title: "\u53D1\u5E03\u5230\u9635\u5BB9\u5E7F\u573A",
  team_edit_publish_confirm_body: "\u53D1\u5E03\u540E\uFF0C\u672C\u5730\u4F1A\u540C\u6B65\u4FDD\u5B58\u9635\u5BB9\u3002\u516C\u5F00\u9635\u5BB9\u5C06\u5728\u9635\u5BB9\u5E7F\u573A\u5C55\u793A\u7ED9\u5176\u4ED6\u73A9\u5BB6\u3002",
  team_edit_publish_confirm_ok: "\u6211\u77E5\u9053\u4E86",
  team_edit_publish_success: "\u53D1\u5E03\u6210\u529F",
  team_edit_publish_success_reward: "\u53D1\u5E03\u6210\u529F \xB7 \u5956\u52B1 +{{coin}} \u6D1B\u5955\u5E01",
  team_edit_publish_sync_failed: "\u672C\u5730\u5DF2\u4FDD\u5B58\uFF0C\u4F46\u5E7F\u573A\u540C\u6B65\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  team_edit_publish_sync_failed_reason: "\u672C\u5730\u5DF2\u4FDD\u5B58\uFF0C\u4F46\u5E7F\u573A\u540C\u6B65\u5931\u8D25\uFF1A{{msg}}",
  team_edit_update_success: "\u66F4\u65B0\u6210\u529F",
  team_edit_login_guide_title: "\u767B\u5F55\u540E\u5206\u4EAB\u9635\u5BB9",
  team_edit_login_guide_body: "\u5206\u4EAB\u9635\u5BB9\u5230\u5E7F\u573A\u9700\u8981\u767B\u5F55\u8D26\u53F7\uFF0C\u672A\u767B\u5F55\u65F6\u53EA\u80FD\u4FDD\u5B58\u5728\u672C\u5730\u3002",
  team_edit_go_login: "\u53BB\u767B\u5F55",
  team_list_count: "\u652F\u961F\u4F0D\uFF08\u672C\u5730\u4FDD\u5B58\uFF09",
  team_list_shared_badge: "\u5DF2\u5206\u4EAB",
  team_list_publish_failed_badge: "\u53D1\u5E03\u5931\u8D25",
  team_list_duplicate_family_badge: "\u91CD\u590D\u5BB6\u65CF",
  team_list_delete: "\u5220\u9664",
  team_list_create: "\u65B0\u5EFA\u961F\u4F0D",
  team_list_scan_entry: "\u626B\u63CF\u622A\u56FE\u5BFC\u5165",
  team_list_search_placeholder: "\u641C\u7D22\u961F\u4F0D\u540D/\u6210\u5458\u7CBE\u7075\u540D\uFF08\u652F\u6301\u62FC\u97F3\uFF09",
  team_list_filter_all: "\u5168\u90E8",
  team_list_filter_shared: "\u4EC5\u5DF2\u5206\u4EAB",
  team_list_empty: "\u6682\u65E0\u961F\u4F0D\uFF0C\u70B9\u51FB\u300C\u65B0\u5EFA\u961F\u4F0D\u300D\u5F00\u59CB\u914D\u7F6E\u3002",
  team_list_no_match: "\u672A\u627E\u5230\u5339\u914D\u7684\u961F\u4F0D",
  team_sync_title: "\u9635\u5BB9\u4E91\u540C\u6B65",
  team_sync_last: "\u4E0A\u6B21\u540C\u6B65: {{time}}",
  team_sync_never: "\u4ECE\u672A\u540C\u6B65",
  team_sync_syncing: "\u540C\u6B65\u4E2D\u2026",
  team_sync_full_upload: "\u5168\u91CF\u4E0A\u4F20",
  team_sync_incremental: "\u589E\u91CF\u4E0A\u4F20",
  team_sync_restore: "\u4ECE\u4E91\u7AEF\u6062\u590D",
  team_sync_need_login: "\u767B\u5F55\u540E\u53EF\u5C06\u9635\u5BB9\u540C\u6B65\u5230\u4E91\u7AEF\uFF0C\u8DE8\u8BBE\u5907\u6062\u590D",
  team_sync_uploaded: "\u5DF2\u4E0A\u4F20 {{count}} \u652F\u9635\u5BB9\u5230\u4E91\u7AEF",
  team_sync_uploaded_one: "\u5DF2\u4E0A\u4F20 {{count}} \u652F\u9635\u5BB9\u5230\u4E91\u7AEF",
  team_sync_uploaded_other: "\u5DF2\u4E0A\u4F20 {{count}} \u652F\u9635\u5BB9\u5230\u4E91\u7AEF",
  team_sync_incremental_done: "\u589E\u91CF\u540C\u6B65\u6210\u529F\uFF1A\u4E0A\u4F20 {{upserted}} \u652F\uFF0C\u5220\u9664 {{deleted}} \u652F",
  team_sync_no_changes: "\u65E0\u53D8\u66F4\uFF0C\u65E0\u9700\u540C\u6B65",
  team_sync_upload_failed: "\u4E0A\u4F20\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  team_sync_incremental_failed: "\u589E\u91CF\u540C\u6B65\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  team_sync_restore_failed: "\u6062\u590D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  team_sync_restore_confirm_title: "\u4ECE\u4E91\u7AEF\u6062\u590D",
  team_sync_restore_confirm_body: "\u5C06\u4ECE\u4E91\u7AEF\u8986\u76D6\u672C\u5730\u6240\u6709\u961F\u4F0D\u914D\u7F6E\uFF0C\u672C\u5730\u73B0\u6709\u961F\u4F0D\u4F1A\u88AB\u66FF\u6362\u3002\u786E\u5B9A\u7EE7\u7EED\u5417\uFF1F",
  team_sync_restored: "\u5DF2\u4ECE\u4E91\u7AEF\u6062\u590D {{count}} \u652F\u9635\u5BB9",
  team_sync_restored_one: "\u5DF2\u4ECE\u4E91\u7AEF\u6062\u590D {{count}} \u652F\u9635\u5BB9",
  team_sync_restored_other: "\u5DF2\u4ECE\u4E91\u7AEF\u6062\u590D {{count}} \u652F\u9635\u5BB9",
  team_sync_restored_migrated: "\u5DF2\u6062\u590D {{count}} \u652F\u9635\u5BB9\uFF08\u5176\u4E2D {{migrated}} \u652F\u4E3A\u8DE8\u7248\u672C\u8FC1\u79FB\uFF09",
  team_sync_restored_migrated_one: "\u5DF2\u6062\u590D {{count}} \u652F\u9635\u5BB9\uFF08\u5176\u4E2D {{migrated}} \u652F\u4E3A\u8DE8\u7248\u672C\u8FC1\u79FB\uFF09",
  team_sync_restored_migrated_other: "\u5DF2\u6062\u590D {{count}} \u652F\u9635\u5BB9\uFF08\u5176\u4E2D {{migrated}} \u652F\u4E3A\u8DE8\u7248\u672C\u8FC1\u79FB\uFF09",
  team_sync_restored_skipped: "\u6062\u590D {{count}} \u652F\uFF08\u8FC1\u79FB {{migrated}} \u652F\uFF09\uFF0C{{skipped}} \u652F\u56E0\u6570\u636E\u5305\u4E0D\u517C\u5BB9\u8DF3\u8FC7",
  team_sync_restored_skipped_one: "\u6062\u590D {{count}} \u652F\uFF08\u8FC1\u79FB {{migrated}} \u652F\uFF09\uFF0C{{skipped}} \u652F\u56E0\u6570\u636E\u5305\u4E0D\u517C\u5BB9\u8DF3\u8FC7",
  team_sync_restored_skipped_other: "\u6062\u590D {{count}} \u652F\uFF08\u8FC1\u79FB {{migrated}} \u652F\uFF09\uFF0C{{skipped}} \u652F\u56E0\u6570\u636E\u5305\u4E0D\u517C\u5BB9\u8DF3\u8FC7",
  team_draft_title: "\u7EE7\u7EED\u4E0A\u6B21\u7684\u7F16\u8F91\uFF1F",
  team_draft_body: "\u68C0\u6D4B\u5230\u4E0A\u6B21\u6709\u672A\u4FDD\u5B58\u7684\u961F\u4F0D\u7F16\u8F91\uFF0C\u662F\u5426\u7EE7\u7EED\uFF1F",
  team_draft_new: "\u65B0\u5EFA",
  team_draft_continue: "\u7EE7\u7EED",
  team_delete_title: "\u5220\u9664\u961F\u4F0D",
  team_delete_confirm: "\u786E\u5B9A\u5220\u9664\u201C{{name}}\u201D\u5417\uFF1F",
  team_shared_delete_title: "\u5220\u9664\u9635\u5BB9",
  team_shared_delete_body: "\u201C{{name}}\u201D\u5DF2\u5206\u4EAB\u5230\u5E7F\u573A\uFF0C\u8BF7\u9009\u62E9\u64CD\u4F5C\uFF1A",
  team_shared_unshare: "\u53D6\u6D88\u5206\u4EAB",
  team_shared_delete: "\u5220\u9664\u9635\u5BB9",
  team_shared_unshare_done: "\u5DF2\u53D6\u6D88\u5206\u4EAB",
  team_shared_unshare_failed: "\u53D6\u6D88\u5206\u4EAB\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  team_cloud_delete_failed_title: "\u4E91\u7AEF\u5220\u9664\u5931\u8D25",
  team_cloud_delete_failed_body: "\u5E7F\u573A\u5206\u4EAB\u8BB0\u5F55\u672A\u80FD\u6210\u529F\u5220\u9664\uFF08\u53EF\u80FD\u662F\u7F51\u7EDC\u95EE\u9898\uFF09\u3002\u662F\u5426\u4ECD\u8981\u5220\u9664\u672C\u5730\u9635\u5BB9\uFF1F\u672C\u5730\u5220\u9664\u540E\uFF0C\u5E7F\u573A\u7684\u5206\u4EAB\u8BB0\u5F55\u4ECD\u4F1A\u4FDD\u7559\uFF0C\u53EF\u7A0D\u540E\u5728\u5E7F\u573A\u8BE6\u60C5\u9875\u624B\u52A8\u53D6\u6D88\u5206\u4EAB\u3002",
  team_delete_local_only: "\u4EC5\u5220\u9664\u672C\u5730",
  team_scan_title: "\u9635\u5BB9\u626B\u63CF",
  team_edit_title: "\u7F16\u8F91\u961F\u4F0D",
  team_new_title: "\u65B0\u5EFA\u961F\u4F0D",
  team_scan_desc: "\u4E0A\u4F20\u542B\u9635\u5BB9\u4E8C\u7EF4\u7801\u7684\u622A\u56FE\u6216\u5206\u4EAB\u56FE\uFF0C\u81EA\u52A8\u8BC6\u522B\u5E76\u9884\u586B\u65B0\u5EFA\u961F\u4F0D\uFF08Web \u7248\u652F\u6301\u4E8C\u7EF4\u7801\u8BC6\u522B\uFF09\u3002",
  team_scan_pick: "\u9009\u62E9\u56FE\u7247",
  team_scan_scanning: "\u8BC6\u522B\u4E2D\u2026",
  team_scan_hint: "\u652F\u6301\u6E38\u620F\u5206\u4EAB\u56FE / \u9635\u5BB9\u622A\u56FE\u4E2D\u7684\u4E8C\u7EF4\u7801\uFF1B\u8BC6\u522B\u540E\u53EF\u5728\u7F16\u8F91\u9875\u7EE7\u7EED\u8C03\u6574\u3002",
  team_scan_retry: "\u91CD\u65B0\u9009\u62E9",
  team_scan_no_qr: "\u8BC6\u522B\u5931\u8D25\uFF1A\u56FE\u7247\u4E2D\u672A\u68C0\u6D4B\u5230\u4E8C\u7EF4\u7801",
  team_scan_qr_not_lineup: "\u8BC6\u522B\u5931\u8D25\uFF1A\u4E8C\u7EF4\u7801\u4E2D\u672A\u5305\u542B\u6709\u6548\u7684\u9635\u5BB9\u7801",
  team_scan_decode_failed: "\u8BC6\u522B\u5931\u8D25\uFF1A\u9635\u5BB9\u7801\u89E3\u6790\u5F02\u5E38",
  team_scan_result_title: "\u5DF2\u8BC6\u522B {{count}} \u53EA\u7CBE\u7075",
  team_scan_result_title_one: "\u5DF2\u8BC6\u522B {{count}} \u53EA\u7CBE\u7075",
  team_scan_result_title_other: "\u5DF2\u8BC6\u522B {{count}} \u53EA\u7CBE\u7075",
  team_scan_random: "\u968F\u673A\u7CBE\u7075",
  team_scan_random_with_type: "\u968F\u673A\u7CBE\u7075\uFF08{{type}}\uFF09",
  team_scan_result_team_name: "\u961F\u4F0D\u540D\u79F0\uFF1A{{name}}",
  team_scan_result_magic: "\u5171\u9E23\u9B54\u6CD5\uFF1A{{name}}",
  team_scan_rescan: "\u91CD\u65B0\u8BC6\u522B",
  team_scan_confirm: "\u786E\u8BA4\u5BFC\u5165\uFF0C\u7EE7\u7EED\u7F16\u8F91",
  team_scan_default_team_name: "\u626B\u63CF\u5BFC\u5165\u961F\u4F0D",
  team_scan_handoff_done: "\u5DF2\u586B\u5165\u7F16\u8F91\u9875\uFF0C\u53EF\u7EE7\u7EED\u8C03\u6574",
  tools_lineup_scan: "\u9635\u5BB9\u626B\u63CF",
  tools_lineup_scan_desc: "\u622A\u56FE\u4E8C\u7EF4\u7801\u8BC6\u522B\u5EFA\u961F",
  tools_battle_history: "\u5BF9\u5C40\u5386\u53F2",
  tools_battle_history_desc: "\u67E5\u770B\u5386\u53F2\u5BF9\u5C40\u8BB0\u5F55\u4E0E\u56DE\u5408\u56DE\u653E",
  tools_settings: "\u8BBE\u7F6E",
  tools_settings_desc: "\u6570\u636E\u5305\u7BA1\u7406\u3001\u670D\u52A1\u7AEF\u5730\u5740\u914D\u7F6E",
  pet_detail_matchup_neutral: "\u5747\u52BF",
  pet_detail_matchup_our_damage: "\u6211\u65B9\u6253\u5BF9\u65B9 {{percent}}%",
  pet_detail_matchup_their_damage: "\u5BF9\u65B9\u6253\u6211 {{percent}}%",
  pet_detail_matchup_hits: "\u51FB",
  pet_detail_matchup_switch_hp: "\u6362\u5165\u5269 {{hp}}%",
  pet_detail_back_to_dex: "\u8FD4\u56DE\u56FE\u9274",
  local_ai_battle_evolution_resolve_failed: "\u8FDB\u5316\u65B9\u5411\u6062\u590D\u5931\u8D25",
  calculator_blood_tag: "\u8840",
  calculator_fallback_enemy: "\u654C\u65B9",
  calculator_fallback_ally: "\u6211\u65B9",
  online_battle_log_ws_closed: "\u8FDE\u63A5\u5DF2\u5173\u95ED",
  online_battle_log_ws_error: "\u8FDE\u63A5\u9519\u8BEF",
  online_battle_log_opponent_joined: "\u5BF9\u624B\u5DF2\u52A0\u5165\uFF1A{{name}}",
  online_battle_log_opponent_confirmed: "\u5BF9\u624B\u5DF2\u786E\u8BA4\u9996\u53D1",
  online_battle_log_battle_start: "\u5BF9\u6218\u5F00\u59CB\uFF01\u56DE\u5408 {{turn}}",
  online_battle_log_turn_end: "\u7B2C {{turn}} \u56DE\u5408\u7ED3\u675F",
  online_battle_log_choose_switch: "\u8BF7\u9009\u62E9\u66FF\u6362\u7CBE\u7075\uFF08{{reason}}\uFF09",
  online_battle_log_choose_evolution: "\u8BF7\u9009\u62E9\u8FDB\u5316\u65B9\u5411",
  online_battle_log_match_end: "\u5BF9\u5C40\u7ED3\u675F\uFF1A{{reason}}",
  online_battle_log_report_success: "\u4E0A\u62A5\u6210\u529F\uFF08match_id={{matchId}}\uFF09",
  online_battle_log_report_failed: "\u4E0A\u62A5\u5931\u8D25",
  online_battle_log_report_queued: "\u4E0A\u62A5\u5931\u8D25\uFF0C\u5DF2\u52A0\u5165\u91CD\u8BD5\u961F\u5217",
  online_battle_log_starter_confirmed: "\u5DF2\u786E\u8BA4\u9996\u53D1",
  online_battle_log_use_skill: "\u4F7F\u7528\u6280\u80FD\uFF1A{{skillId}}",
  online_battle_log_switch_pet: "\u66FF\u6362\u7CBE\u7075\uFF08{{petId}}\uFF09",
  online_battle_log_evolution_chosen: "\u5DF2\u9009\u62E9\u8FDB\u5316\u65B9\u5411",
  online_battle_log_forfeited: "\u5DF2\u6295\u964D",
  local_ai_battle_pet_fainted: "\uFF08\u9635\u4EA1\uFF09",
  local_ai_battle_hp_percent: "\uFF08{{percent}}%\uFF09",
  pet_compare_remove: "\u79FB\u9664",
  self_battle_lineup_code_import: "\u9635\u5BB9\u7801\u5BFC\u5165",
  self_battle_turn_unit: "\u56DE\u5408",
  plaza_lineup_tag_balance: "\u5E73\u8861\u961F",
  plaza_lineup_tag_system: "\u4F53\u7CFB\u961F",
  plaza_lineup_tag_research: "\u79D1\u7814",
  plaza_lineup_tag_original: "\u539F\u521B",
  plaza_lineup_tag_repost: "\u8F6C\u8F7D",
  msg_settings_follower_receive: "\u63A5\u6536",
  analytics_usage_count_unit: "\u6B21",
  analytics_win_count_unit: "\u80DC",
  analytics_loss_count_unit: "\u8D1F",
  ai_battle_ready_position: "{{n}}\u53F7\u4F4D",
  term_glossary_tab_imprint: "\u5370\u8BB0",
  term_glossary_tab_buff: "\u589E\u76CA",
  term_glossary_tab_debuff: "\u51CF\u76CA",
  term_glossary_tab_weather: "\u5929\u6C14",
  term_glossary_tab_other: "\u5176\u4ED6",
  edit_profile_unnamed_user: "\u672A\u547D\u540D\u7528\u6237",
  pet_config_share_header: "\u7528\u6237\u5206\u4EAB",
  pet_config_share_desc: "\u6765\u81EA\u793E\u533A\u73A9\u5BB6\u7684\u57F9\u517B\u914D\u7F6E\u6295\u7A3F",
  pet_config_lineup_header: "\u5305\u542B\u8BE5\u7CBE\u7075\u7684\u9635\u5BB9",
  pet_config_lineup_desc: "\u6765\u81EA\u793E\u533A\u73A9\u5BB6\u7684\u9635\u5BB9\u5206\u4EAB",
  pet_config_login_hint: "\u767B\u5F55\u540E\u67E5\u770B\u73A9\u5BB6\u5206\u4EAB",
  pet_config_empty_training: "\u6682\u65E0\u73A9\u5BB6\u5206\u4EAB\u6B64\u7CBE\u7075\u7684\u57F9\u517B\u914D\u7F6E",
  pet_config_empty_lineup: "\u6682\u65E0\u5305\u542B\u6B64\u7CBE\u7075\u7684\u516C\u5F00\u9635\u5BB9",
  pet_config_load_failed: "\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  pet_config_loading: "\u52A0\u8F7D\u4E2D\u2026",
  pet_config_like: "\u8D5E",
  pet_config_comment: "\u8BC4\u8BBA",
  pet_config_extract_header: "\u9635\u5BB9\u62C6\u5206",
  pet_config_extract_desc: "\u4ECE\u516C\u5F00\u5206\u4EAB\u9635\u5BB9\u4E2D\u62C6\u5206\u7684\u7CBE\u7075\u914D\u7F6E\uFF08\u670D\u52A1\u7AEF\u8BA1\u7B97\uFF09",
  pet_config_extract_empty: "\u6682\u65E0\u5305\u542B\u6B64\u7CBE\u7075\u7684\u516C\u5F00\u9635\u5BB9",
  pet_config_source_lineup: "\u6765\u6E90\u9635\u5BB9",
  pet_config_bloodline_leader: "\u9996\u9886\u8840\u8109",
  pet_config_bloodline_type: "{{element}}\u7CFB\u8840\u8109",
  pet_config_bloodline_none: "\u65E0\u8840\u8109",
  pet_config_battle_data_header: "\u5B9E\u6218\u6570\u636E",
  pet_config_battle_data_desc_builds: "\u6765\u81EA\u5BF9\u5C40\u8BB0\u5F55\u7684\u7CBE\u7075\u914D\u7F6E\uFF08AI\u5BF9\u6218 / \u4EBA\u4EBA\u5BF9\u6218 / \u6218\u6597\u52A9\u624B\uFF09",
  pet_config_battle_data_desc_lineups: "\u6765\u81EA\u5BF9\u5C40\u8BB0\u5F55\u7684\u9635\u5BB9\uFF08\u53EF\u80FD\u6B8B\u7F3A\uFF0C\u4EC5\u4F9B\u53C2\u8003\uFF09",
  pet_config_battle_data_empty: "\u6682\u65E0\u5305\u542B\u6B64\u7CBE\u7075\u7684\u5BF9\u5C40\u8BB0\u5F55",
  pet_config_battle_source_ai: "AI\u5BF9\u6218",
  pet_config_battle_source_human: "\u4EBA\u4EBA\u5BF9\u6218",
  pet_config_battle_source_assistant: "\u6218\u6597\u52A9\u624B",
  pet_config_battle_source_manual: "\u624B\u52A8\u8BB0\u5F55",
  pet_config_battle_result_win: "\u80DC",
  pet_config_battle_result_loss: "\u8D1F",
  pet_config_battle_result_draw: "\u5E73",
  pet_config_battle_chip_nature: "\u6027\u683C\uFF1A{{value}}",
  pet_config_battle_chip_trait: "\u7279\u6027\uFF1A{{value}}",
  pet_config_battle_chip_bloodline_leader: "\u8840\u8109\uFF1A\u9996\u9886",
  pet_config_battle_chip_bloodline_element: "\u8840\u8109\uFF1A{{element}}",
  pet_config_battle_chip_skills: "\u6280\u80FD\uFF1A{{skills}}",
  pet_config_battle_my_side: "\u6211\u65B9",
  pet_config_battle_opponent_side: "\u5BF9\u65B9",
  pet_config_battle_time_just_now: "\u521A\u521A",
  pet_config_battle_time_minutes: "{{num}}\u5206\u949F\u524D",
  pet_config_battle_time_hours: "{{num}}\u5C0F\u65F6\u524D",
  pet_config_battle_time_days: "{{num}}\u5929\u524D",
  data_proposal_my_title: "\u6211\u7684\u6570\u636E\u4FEE\u6B63\u63D0\u6848",
  data_proposal_submit_title: "\u63D0\u4EA4\u6570\u636E\u4FEE\u6B63\u63D0\u6848",
  data_proposal_submit_btn: "\u63D0\u4EA4\u63D0\u6848",
  data_proposal_submitting: "\u63D0\u4EA4\u4E2D\u2026",
  data_proposal_filter_all: "\u5168\u90E8",
  data_proposal_filter_pending: "\u5F85\u5BA1\u6838",
  data_proposal_filter_reviewing: "\u5BA1\u6838\u4E2D",
  data_proposal_filter_approved: "\u5DF2\u901A\u8FC7",
  data_proposal_filter_applied: "\u5DF2\u5E94\u7528",
  data_proposal_filter_rejected: "\u5DF2\u62D2\u7EDD",
  data_proposal_filter_withdrawn: "\u5DF2\u64A4\u56DE",
  data_proposal_status_pending: "\u5F85\u5BA1\u6838",
  data_proposal_status_reviewing: "\u5BA1\u6838\u4E2D",
  data_proposal_status_approved: "\u5DF2\u901A\u8FC7",
  data_proposal_status_applied: "\u5DF2\u5E94\u7528",
  data_proposal_status_rejected: "\u5DF2\u62D2\u7EDD",
  data_proposal_status_withdrawn: "\u5DF2\u64A4\u56DE",
  data_proposal_target_pet: "\u7CBE\u7075",
  data_proposal_target_skill: "\u6280\u80FD",
  data_proposal_target_pet_skill: "\u7CBE\u7075\u6280\u80FD",
  data_proposal_target_card_title: "\u63D0\u6848\u76EE\u6807",
  data_proposal_target_form_meta: "\u5F62\u6001 UID\uFF1A{{uid}} \xB7 \u7C7B\u578B\uFF1A{{type}}",
  data_proposal_target_skill_meta: "\u6280\u80FD ID\uFF1A{{id}} \xB7 \u5206\u7C7B\uFF1A{{category}} \xB7 \u5C5E\u6027\uFF1A{{type}}",
  data_proposal_pack_family: "\u6570\u636E\u5305\u65CF",
  data_proposal_pack_version: "\u6570\u636E\u5305\u7248\u672C",
  data_proposal_pack_not_configured: "\uFF08\u672A\u914D\u7F6E\uFF09",
  data_proposal_pack_unsupported: "\u5F53\u524D\u6570\u636E\u5305\u4E0D\u652F\u6301\u63D0\u6848\u63D0\u4EA4\uFF08\u7F3A\u5C11\u6570\u636E\u5305\u65CF\u4FE1\u606F\uFF09\u3002\u8BF7\u5347\u7EA7\u5230 schema 4.0 \u6570\u636E\u5305\u3002",
  data_proposal_target_label: "\u4FEE\u6B63\u76EE\u6807\u7C7B\u578B",
  data_proposal_target_id_label: "\u76EE\u6807 ID",
  data_proposal_target_id_placeholder: "\u5982\u6280\u80FD game_skill_id \u6216\u7CBE\u7075 form_uid",
  data_proposal_field_changes: "\u5B57\u6BB5\u53D8\u66F4",
  data_proposal_field_name: "\u5B57\u6BB5\u540D",
  data_proposal_old_value: "\u539F\u503C",
  data_proposal_new_value: "\u65B0\u503C",
  data_proposal_add_change: "\u6DFB\u52A0\u5B57\u6BB5\u53D8\u66F4",
  data_proposal_reason: "\u4FEE\u6539\u7406\u7531",
  data_proposal_reason_placeholder: "\u8BF4\u660E\u4FEE\u6B63\u539F\u56E0\uFF08\u5FC5\u586B\uFF09",
  data_proposal_source: "\u6765\u6E90\u5F15\u7528",
  data_proposal_source_placeholder: "\u5982 Bwiki \u94FE\u63A5 / \u6E38\u620F\u5B9E\u6D4B\u622A\u56FE\uFF08\u5FC5\u586B\uFF09",
  data_proposal_pack: "\u6570\u636E\u5305",
  data_proposal_changes: "\u5B57\u6BB5\u53D8\u66F4",
  data_proposal_withdraw: "\u64A4\u56DE",
  data_proposal_withdraw_confirm: "\u786E\u8BA4\u64A4\u56DE\u8BE5\u63D0\u6848\uFF1F\u64A4\u56DE\u540E\u4E0D\u53EF\u6062\u590D\u3002",
  data_proposal_withdraw_ok: "\u63D0\u6848\u5DF2\u64A4\u56DE",
  data_proposal_withdraw_failed: "\u64A4\u56DE\u5931\u8D25\uFF08\u53EF\u80FD\u5DF2\u88AB\u5BA1\u6838\uFF09",
  data_proposal_review_comment: "\u5BA1\u6838\u610F\u89C1",
  data_proposal_review_info: "\u5BA1\u6838\u4FE1\u606F",
  data_proposal_reviewer: "\u5BA1\u6838\u8005",
  data_proposal_review_time: "\u5BA1\u6838\u65F6\u95F4",
  data_proposal_applied_info: "\u5E94\u7528\u4FE1\u606F",
  data_proposal_applied_time: "\u5E94\u7528\u65F6\u95F4",
  data_proposal_release_id: "\u53D1\u5E03 ID",
  data_proposal_load_failed: "\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  data_proposal_empty: "\u6682\u65E0\u63D0\u6848\u3002\u70B9\u51FB\u53F3\u4E0A\u89D2\u300C\u63D0\u4EA4\u63D0\u6848\u300D\u53D1\u8D77\u6570\u636E\u4FEE\u6B63\u3002",
  data_proposal_submit_empty: "\u8BF7\u586B\u5199\u76EE\u6807 ID\u3001\u5B57\u6BB5\u53D8\u66F4\u3001\u7406\u7531\u4E0E\u6765\u6E90\u5F15\u7528",
  data_proposal_submit_empty_changes: "\u8BF7\u81F3\u5C11\u586B\u5199\u4E00\u6761\u5B57\u6BB5\u53D8\u66F4",
  data_proposal_submit_empty_reason: "\u8BF7\u586B\u5199\u4FEE\u6539\u7406\u7531",
  data_proposal_submit_empty_source: "\u8BF7\u586B\u5199\u6765\u6E90\u5F15\u7528",
  data_proposal_submit_ok: "\u63D0\u6848\u5DF2\u63D0\u4EA4\uFF0C\u7B49\u5F85\u5BA1\u6838",
  data_proposal_submit_failed: "\u63D0\u4EA4\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  lineup_member_view_build: "\u67E5\u770B\u7CBE\u7075\u914D\u7F6E",
  plaza_detail_close_build: "\u5173\u95ED",
  lineup_member_types: "\u5C5E\u6027",
  lineup_member_nature: "\u6027\u683C",
  lineup_member_iv: "IV \u52A0\u70B9",
  lineup_member_bloodline: "\u8840\u8109",
  lineup_member_skills: "\u6280\u80FD",
  lineup_member_empty_skill: "\u7A7A",
  lineup_member_ball: "\u7CBE\u7075\u7403",
  lineup_member_no_build_data: "\u8BE5\u7CBE\u7075\u6682\u65E0\u5FEB\u7167\u914D\u7F6E\u6570\u636E",
  online_battle_log_reconnected: "\u5DF2\u91CD\u65B0\u8FDE\u63A5\uFF0C\u7B2C {{turn}} \u56DE\u5408\u6062\u590D",
  online_battle_opponent_offline_banner: "\u5BF9\u624B\u5DF2\u65AD\u7EBF\uFF0C{{seconds}} \u79D2\u5185\u672A\u56DE\u5F52\u5C06\u5224\u8D1F",
  online_battle_opponent_offline_expired: "\u5BF9\u624B\u5DF2\u8D85\u51FA\u91CD\u8FDE\u5BBD\u9650\u671F\uFF0C\u7B49\u5F85\u670D\u52A1\u7AEF\u5224\u5B9A",
  online_battle_opponent_back_toast: "\u5BF9\u624B\u5DF2\u56DE\u5F52\uFF0C\u5BF9\u5C40\u7EE7\u7EED",
  online_battle_log_opponent_offline: "\u5BF9\u624B\u5DF2\u65AD\u7EBF\uFF0C\u8FDB\u5165\u91CD\u8FDE\u5BBD\u9650\u671F",
  online_battle_log_opponent_back: "\u5BF9\u624B\u5DF2\u56DE\u5F52",
  challenge_toast_title: "\u795E\u79D8\u4EBA\u53D1\u8D77\u5BF9\u6218",
  challenge_toast_subtitle: "\u63A5\u53D7\u6311\u6218\uFF0C\u7ACB\u5373\u5F00\u6218",
  challenge_toast_expire_seconds: "{{seconds}} \u79D2\u540E\u6311\u6218\u5931\u6548",
  challenge_toast_accept: "\u5E94\u6218",
  challenge_toast_accepting: "\u914D\u5BF9\u4E2D..",
  challenge_toast_ignore: "\u5FFD\u7565",
  challenge_toast_err_no_team: "\u6682\u65E0\u51FA\u6218\u961F\u4F0D\uFF0C\u8BF7\u5148\u5230\u300C\u5C0F\u961F\u300D\u9875\u521B\u5EFA",
  challenge_toast_err_no_pet: "\u51FA\u6218\u961F\u4F0D\u65E0\u53EF\u7528\u7CBE\u7075",
  challenge_toast_err_accept_failed: "\u5E94\u6218\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  challenge_toast_err_network: "\u7F51\u7EDC\u5F02\u5E38\uFF0C\u8BF7\u91CD\u8BD5",
  challenge_toast_no_more: "\u4E0D\u518D\u5F39\u51FA\uFF08\u53EF\u5728\u8BBE\u7F6E\u4E2D\u91CD\u65B0\u5F00\u542F\uFF09",
  post_review_title: "\u9635\u5BB9\u70B9\u8BC4",
  post_review_tag: "\u6765\u81EA\u5BF9\u6218",
  post_review_opponent_prefix: "\u5BF9\u65B9\u9635\u5BB9",
  post_review_like: "\u70B9\u8D5E\u9635\u5BB9",
  post_review_rating: "\u9635\u5BB9\u8BC4\u5206",
  post_review_comment_label: "\u6587\u5B57\u70B9\u8BC4\uFF08\u53EF\u9009\uFF09",
  post_review_comment_hint: "\u8BF4\u8BF4\u8FD9\u4E2A\u9635\u5BB9\u7684\u7279\u70B9...",
  post_review_submit: "\u63D0\u4EA4",
  post_review_submitting: "\u63D0\u4EA4\u4E2D...",
  post_review_skip: "\u8DF3\u8FC7",
  post_review_success: "\u70B9\u8BC4\u5DF2\u63D0\u4EA4",
  post_review_err_not_found: "\u5BF9\u5C40\u8BB0\u5F55\u5C1A\u672A\u540C\u6B65\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  post_review_err_retry: "\u7F51\u7EDC\u9519\u8BEF\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  iv_stat_speed: "\u901F\u5EA6",
  iv_stat_attack: "\u7269\u653B",
  iv_stat_magic_attack: "\u9B54\u653B",
  iv_stat_hp: "HP",
  iv_stat_defense: "\u7269\u9632",
  iv_stat_magic_defense: "\u9B54\u9632",
  iv_title_format: "\u4E2A\u4F53\u503C\uFF08\u5DF2\u9009 {{selected}} / {{max}}\uFF09",
  iv_hint: "\u70B9\u51FB\u9009\u62E9\u6570\u503C\uFF0C\u5DF2\u9009\u9879\u518D\u70B9\u51FB\u53EF\u53D6\u6D88\u3002\u6700\u591A\u540C\u65F6\u9009 {{max}} \u9879\u3002",
  iv_warning: "\u63D0\u793A\uFF1A\u672C\u5730\u9635\u5BB9\u8BF7\u4F7F\u7528\u771F\u5B9E\u52A0\u70B9\u4EE5\u4FBF\u5BF9\u6218\u8BA1\u7B97\uFF1B\u5206\u4EAB\u5230\u793E\u533A\u65F6\uFF0C\u4E2A\u4F53\u503C\u5C06\u6309\u6240\u9009\u52A0\u70B9\u81EA\u52A8\u52A0\u6EE1\u3002",
  iv_max_tip: "\u4E2A\u4F53\u503C\u6700\u591A\u53EA\u80FD\u540C\u65F6\u9009\u4E2D {{max}} \u9879",
  iv_no_points: "\u65E0\u52A0\u70B9",
  team_recommend_effective_value: "\u6709\u6548\u79CD\u65CF\u503C\uFF08{{value}}\uFF09",
  team_recommend_reason_weak: "\u63A8\u8350\u7406\u7531\uFF1A\u514B\u5236 {{types}}",
  team_recommend_reason_cover: "\u8865\u5168\u6253\u51FB\u9762",
  team_recommend_nature: "\u6027\u683C\uFF1A{{value}}",
  team_recommend_ivs: "\u4E2A\u4F53\u503C\uFF1A{{value}}",
  team_recommend_bloodline: "\u8840\u8109\uFF1A{{value}}",
  team_recommend_skills: "\u6280\u80FD\uFF1A{{value}}",
  team_recommend_none: "\u65E0",
  team_recommend_add: "\u52A0\u5165\u9635\u5BB9",
  team_recommend_next: "\u6362\u4E00\u4E2A",
  team_recommend_join: "\u3001",
  team_analysis_empty: "\u8BF7\u5148\u9009\u62E9\u7CBE\u7075",
  team_analysis_title: "\u9635\u5BB9\u5206\u6790",
  team_analysis_member_count_format: "{{count}} \u53EA\u7CBE\u7075",
  team_analysis_member_count_format_one: "{{count}} \u53EA\u7CBE\u7075",
  team_analysis_member_count_format_other: "{{count}} \u53EA\u7CBE\u7075",
  team_analysis_attack_distribution: "\u653B\u5411\u5206\u5E03",
  team_analysis_no_attack: "\u6682\u65E0\u653B\u51FB\u6280\u80FD",
  team_analysis_dir_physical: "\u7269\u653B",
  effective_stats_profile_default: "\u7EFC\u5408\u5E73\u8861",
  effective_stats_profile_physical_attack: "\u7269\u653B",
  effective_stats_profile_magic_attack: "\u9B54\u653B",
  effective_stats_profile_physical_defense: "\u7269\u9632",
  effective_stats_profile_magic_defense: "\u9B54\u9632",
  team_analysis_dir_magical: "\u9B54\u653B",
  team_analysis_dir_mixed: "\u53CC\u4FEE",
  team_analysis_weakness: "\u5F31\u70B9",
  team_analysis_no_weakness: "\u65E0\u5F31\u70B9",
  team_analysis_fatal: "\u6613\u88AB\u514B\u5236",
  team_analysis_resistance: "\u62B5\u6297\u9762",
  team_analysis_no_resistance: "\u65E0\u62B5\u6297",
  team_analysis_coverage: "\u6253\u51FB\u9762",
  team_analysis_coverage_summary: "\u8986\u76D6 {{covered}}/18 \xB7 \u514B\u5236 {{super}}/18",
  team_analysis_position_section: "\u7CBE\u7075\u5B9A\u4F4D",
  team_analysis_no_position: "\u6682\u65E0\u5B9A\u4F4D",
  team_analysis_type_normal: "\u666E\u901A",
  team_analysis_type_fire: "\u706B",
  team_analysis_type_water: "\u6C34",
  team_analysis_type_grass: "\u8349",
  team_analysis_type_electric: "\u7535",
  team_analysis_type_ice: "\u51B0",
  team_analysis_type_fighting: "\u683C\u6597",
  team_analysis_type_poison: "\u6BD2",
  team_analysis_type_ground: "\u5730\u9762",
  team_analysis_type_flying: "\u98DE\u884C",
  team_analysis_type_psychic: "\u8D85\u80FD",
  team_analysis_type_bug: "\u866B",
  team_analysis_type_rock: "\u5CA9\u77F3",
  team_analysis_type_ghost: "\u5E7D\u7075",
  team_analysis_type_dragon: "\u9F99",
  team_analysis_type_dark: "\u6076",
  team_analysis_type_steel: "\u94A2",
  team_analysis_type_fairy: "\u5996\u7CBE",
  team_analysis_pos_starter: "\u8D77\u70B9",
  team_analysis_pos_carry: "\u7EC8\u7AEF",
  team_analysis_pos_interceptor: "\u62E6\u622A",
  team_analysis_pos_transit: "\u4E2D\u8F6C",
  team_analysis_pos_support: "\u8F85\u52A9",
  team_analysis_role_joint_offense: "\u8054\u653B",
  team_analysis_role_joint_defense: "\u8054\u9632",
  team_analysis_ext_control: "\u63A7\u573A",
  team_analysis_ext_sweeper: "\u6536\u5272",
  team_analysis_ext_slow_setup: "\u6162\u5F3A\u5316\u624B",
  team_analysis_ext_spiker: "\u6492\u9489",
  team_analysis_ext_staller: "\u8D56\u573A",
  team_analysis_ext_trapper: "\u6355\u83B7",
  team_analysis_ext_interrupter: "\u6253\u65AD",
  team_analysis_mark_clear: "\u503E\u6CFB",
  team_analysis_rule_starter: "\u9AD8\u653B\u79CD\u65CF\u503C\uFF08\u524D 30% \u6863\uFF09\u6216\u643A\u5E26\u5E94\u5BF9\u72B6\u6001/\u5370\u8BB0/\u5F00\u5929\u6C14/\u4E0A buff \u6280\u80FD",
  team_analysis_rule_carry: "\u7269\u79CD\u540D\u5355\u786C\u5339\u914D\uFF0813 \u79CD\u4F9D\u8D56\u961F\u53CB\u5EFA\u7ACB\u4F18\u52BF\u7684\u6536\u5C3E\u6838\u5FC3\uFF09",
  team_analysis_rule_interceptor: "\u643A\u5E26\u5F3A\u5316\u6D88\u9664/\u9632\u5FA1\u6280\u80FD\u4E14\u9AD8\u8010\u4E45",
  team_analysis_rule_transit: "\u643A\u5E26\u9000\u573A\uFF08\u8131\u79BB/\u8FC5\u6377/\u63A9\u62A4\u7B49\uFF09\u6216\u5148\u624B\u6280\u80FD",
  team_analysis_rule_support: "\u589E\u76CA\u6280\u80FD+\u51FB\u9F13\u4F20\u82B1/\u6D01\u7656\uFF0C\u6216\u6625\u82B1\u5154/\u52A0\u5927\u529F\u7387\u56DE\u80FD",
  team_analysis_rule_joint_offense: "\u8865\u5145\u7EC8\u7AEF\u672A\u8986\u76D6\u7684\u514B\u5236\u9762\uFF08\u975E\u7EC8\u7AEF\u7CBE\u7075\uFF09",
  team_analysis_rule_joint_defense: "\u8865\u5145\u62E6\u622A\u672A\u8986\u76D6\u7684\u62B5\u6297\u9762\uFF08\u975E\u62E6\u622A\u7CBE\u7075\uFF09",
  team_analysis_rule_clear: "\u643A\u5E26\u6E05\u5370\u8BB0\u6280\u80FD\uFF08\u503E\u6CFB/\u711A\u70E7\u70D9\u5370/\u98DF\u8150\u7B49\uFF09",
  team_analysis_rule_control: "\u643A\u5E26\u5F02\u5E38\u72B6\u6001/\u51CF\u901F/\u6492\u9489/\u8D1F\u9762\u5370\u8BB0/\u63A7\u80FD\u6280\u80FD",
  team_analysis_rule_sweeper: "\u9AD8\u901F\u5EA6 + \u9AD8\u5A01\u529B\u5148\u624B\u6280\u80FD",
  team_analysis_rule_slow_setup: "\u643A\u5E26\u5C71\u706B/\u8FC7\u66DD/\u5149\u80FD\u805A\u96C6/\u6C34\u6CE2\u672F",
  team_analysis_rule_spiker: "\u643A\u5E26\u68D8\u523A\u5370\u8BB0/\u8346\u68D8\u5370\u8BB0",
  team_analysis_rule_staller: "\u643A\u5E26\u52A0\u56FA/\u9F13\u52B2\u7C7B buff \u4E14\u9AD8\u8010\u4E45",
  team_analysis_rule_trapper: "\u643A\u5E26\u77F3\u9501/\u6D41\u6C99\uFF08\u6293\u6838\u5FC3\uFF09",
  team_analysis_rule_interrupter: "\u643A\u5E26\u6253\u65AD\u6280\u80FD\uFF08Web \u6570\u636E\u7F3A\u53E3\uFF0C\u6682\u4E0D\u5224\u5B9A\uFF09",
  message_shared_back_aria: "\u8FD4\u56DE\u6D88\u606F\u4E2D\u5FC3",
  message_shared_go_login: "\u53BB\u767B\u5F55",
  chat_offline: "\u8FDE\u63A5\u65AD\u5F00\uFF0C\u91CD\u8FDE\u4E2D",
  chat_ws_disconnected: "\u8FDE\u63A5\u5DF2\u65AD\u5F00\uFF0C\u6B63\u5728\u91CD\u8FDE...",
  contacts_search: "\u641C\u7D22",
  contacts_search_cancel: "\u53D6\u6D88\u641C\u7D22",
  contacts_login_required: "\u901A\u8BAF\u5F55\u4E3A\u4E2A\u4EBA\u6570\u636E\uFF0C\u767B\u5F55\u540E\u53EF\u67E5\u770B\u4F60\u7684\u5173\u6CE8\u5217\u8868\u5E76\u53D1\u8D77\u79C1\u4FE1",
  contacts_load_failed: "\u5173\u6CE8\u5217\u8868\u52A0\u8F7D\u5931\u8D25",
  contacts_load_failed_hint: "\u7F51\u7EDC\u5F02\u5E38\u6216\u670D\u52A1\u4E0D\u53EF\u7528\uFF0C\u8BF7\u91CD\u8BD5",
  contacts_empty: "\u6682\u65E0\u5173\u6CE8\u7684\u7528\u6237",
  contacts_count: "\u5171 {{count}} \u4F4D\u8054\u7CFB\u4EBA",
  contacts_count_one: "\u5171 {{count}} \u4F4D\u8054\u7CFB\u4EBA",
  contacts_count_other: "\u5171 {{count}} \u4F4D\u8054\u7CFB\u4EBA",
  msg_settings_sync_failed: "\u8BBE\u7F6E\u540C\u6B65\u5931\u8D25\uFF0C\u5DF2\u6062\u590D\u539F\u8BBE\u7F6E",
  anti_harass_sync_failed: "\u8BBE\u7F6E\u540C\u6B65\u5931\u8D25\uFF0C\u5DF2\u6062\u590D\u539F\u8BBE\u7F6E",
  notify_quick_reply: "\u56DE\u590D",
  notify_new_message_format: "{{name}} \u53D1\u6765\u79C1\u4FE1",
  notify_comment_jump_hint: "\u8BC4\u8BBA\u8BE6\u60C5\u8BF7\u524D\u5F80\u5BF9\u5E94\u5185\u5BB9\u9875\u67E5\u770B",
  notify_login_required: "\u8BF7\u5148\u767B\u5F55\u540E\u67E5\u770B\u6D88\u606F",
  notify_count_format: "\u5171 {{count}} \u6761",
  notify_count_format_one: "\u5171 {{count}} \u6761",
  notify_count_format_other: "\u5171 {{count}} \u6761",
  notify_load_more_failed: "\u52A0\u8F7D\u5931\u8D25\uFF0C\u70B9\u51FB\u91CD\u8BD5",
  temp_lineup_empty_hint: "\u70B9\u51FB\u53F3\u4E0B\u89D2\u52A0\u53F7\u6DFB\u52A0\u7CBE\u7075",
  temp_lineup_clear: "\u6E05\u7A7A",
  temp_lineup_go_edit: "\u53BB\u7F16\u8F91",
  temp_lineup_pin: "\u56FA\u5B9A\u9762\u677F",
  temp_lineup_unpin: "\u53D6\u6D88\u56FA\u5B9A",
  temp_lineup_close: "\u5173\u95ED",
  temp_lineup_added: "{{name}} \u5DF2\u52A0\u5165\u4E34\u65F6\u9635\u5BB9",
  temp_lineup_manage_label: "\u4E34\u65F6\u9635\u5BB9\u7BA1\u7406",
  evolution_view_detail: "\u67E5\u770B\u8BE6\u60C5",
  evolution_full_title: "\u5B8C\u6574\u8FDB\u5316\u94FE",
  pet_data_detail_title: "\u7CBE\u7075\u6570\u636E",
  pet_data_detail_not_found: "\u672A\u627E\u5230\u8BE5\u7CBE\u7075\u7684\u6570\u636E",
  pet_data_detail_tier_insufficient: "\u6570\u636E\u4E0D\u8DB3",
  pet_data_detail_stat_usage: "\u4F7F\u7528\u6B21\u6570",
  pet_data_detail_stat_winrate: "\u80DC\u7387",
  pet_data_detail_stat_record: "\u80DC\u573A/\u8D1F\u573A",
  pet_data_detail_stat_share: "\u4F7F\u7528\u7387",
  pet_data_detail_matchup_title: "\u5BF9\u4F4D\u80DC\u7387",
  pet_data_detail_matchup_season: "\u8D5B\u5B63",
  pet_data_detail_matchup_asc: "\u5347\u5E8F",
  pet_data_detail_matchup_desc: "\u964D\u5E8F",
  pet_data_detail_matchup_empty: "\u6837\u672C\u4E0D\u8DB3\uFF08\u5BF9\u9635\u22653\u6B21\u624D\u8BA1\u5165\u6392\u540D\uFF09",
  pet_data_detail_matchup_failed: "\u5BF9\u4F4D\u80DC\u7387\u52A0\u8F7D\u5931\u8D25",
  pet_data_detail_teammates: "\u5E38\u89C1\u961F\u53CB",
  pet_data_detail_formations: "\u70ED\u95E8\u9635\u5BB9\uFF08\u542B{{name}}\uFF09",
  pet_data_detail_formations_empty: "\u6682\u65E0\u5305\u542B{{name}}\u7684\u9635\u5BB9\u6570\u636E",
  pet_data_detail_group_online_format: "\u5728\u7EBF{{num}}%",
  pet_data_detail_group_assist_format: "\u52A9\u624B{{num}}%",
  pet_data_detail_group_matches_format: "{{num}}\u6B21",
  pet_data_detail_group_matches_detail_format: "{{num}}\u6B21 \xB7 {{parts}}",
  pet_data_detail_cooccurrence_format: "{{num}}\u6B21 ({{percent}}%)",
  pet_data_detail_usage_count_format: "{{num}}\u6B21",
  pet_form_select_title_default: "\u9009\u62E9\u7CBE\u7075\uFF08\u654C\u65B9\u9635\u5BB9\uFF09",
  pet_form_select_title_format: "\u9009\u62E9\u5F62\u6001 \xB7 {{name}}",
  pet_form_search_family: "\u641C\u7D22\u7CBE\u7075\u540D",
  pet_form_search_form: "\u641C\u7D22\u5F62\u6001\u540D / \u7C7B\u578B",
  pet_form_empty_family: "\u6CA1\u6709\u5339\u914D\u7684\u7CBE\u7075",
  pet_form_empty_form: "\u6CA1\u6709\u5339\u914D\u7684\u5F62\u6001",
  pet_form_back: "\u2190 \u8FD4\u56DE\u9009\u62E9\u7CBE\u7075",
  pet_form_row_stats_format: "{{speed}} \xB7 \u79CD\u65CF\u503C {{total}}",
  pet_form_count_format: "{{num}} \u5F62\u6001",
  eval_detail_title: "\u7EFC\u5408\u8BC4\u4EF7",
  eval_detail_not_found: "\u672A\u627E\u5230\u8BE5\u7CBE\u7075\u7684\u8BC4\u4EF7\u6570\u636E",
  eval_detail_not_found_hint: "\u8BC4\u4EF7\u6570\u636E\u4EC5\u8986\u76D6\u6700\u9AD8\u9636\u5F62\u6001\uFF0C\u8BF7\u4ECE\u7EFC\u5408\u8BC4\u4EF7\u6392\u884C\u699C\u8FDB\u5165",
  eval_detail_five_dims: "\u4E94\u7EF4\u80FD\u529B",
  eval_detail_durability: "\u8010\u4E45\u8BC4\u5206",
  eval_detail_phys_durability: "\u7269\u9632\u8010\u4E45",
  eval_detail_magi_durability: "\u9B54\u9632\u8010\u4E45",
  eval_detail_points: "\u5206",
  eval_detail_raw_score: "\u539F\u59CB\u5206 {{value}}",
  eval_detail_tab_solo: "Solo",
  eval_detail_tab_teammate: "\u6709\u961F\u53CB",
  eval_detail_dim_phys_atk: "\u7269\u653B",
  eval_detail_dim_magi_atk: "\u9B54\u653B",
  eval_detail_dim_phys_def: "\u7269\u9632",
  eval_detail_dim_magi_def: "\u9B54\u9632",
  eval_detail_dim_speed: "\u901F\u5EA6",
  eval_detail_phys_output: "\u7269\u653B\u8F93\u51FA",
  eval_detail_magi_output: "\u9B54\u653B\u8F93\u51FA",
  eval_detail_teammate: "\u961F\u53CB {{name}}",
  eval_detail_final_score: "\u7EFC\u5408\u5206 {{value}}",
  eval_detail_best_nature: "\u6700\u4F18\u6027\u683C\uFF1A{{name}}",
  eval_detail_turns: "\u56DE\u5408",
  eval_detail_total_damage: "\u603B\u4F24\u5BB3",
  eval_detail_kills: "\u51FB\u6740",
  eval_detail_turn_header: "\u7B2C {{turn}} \u56DE\u5408 \xB7 \u7D2F\u8BA1\u4F24\u5BB3 {{damage}} \xB7 \u51FB\u6740 {{kills}}",
  eval_detail_path_empty: "\u6682\u65E0\u64CD\u4F5C\u8DEF\u5F84\u6570\u636E",
  pet_detail_evaluation_rank: "\u7EFC\u5408\u8BC4\u4EF7\u6392\u884C\u699C",
  pet_detail_evaluation_detail: "\u8BE6\u7EC6\u8BC4\u4EF7",
  team_share_title: "\u5206\u4EAB\u9635\u5BB9",
  team_share_close: "\u5173\u95ED",
  team_share_creating: "\u6B63\u5728\u751F\u6210\u5206\u4EAB\u56FE\u2026",
  team_share_render_failed: "\u5206\u4EAB\u56FE\u751F\u6210\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  team_share_hint: "\u70B9\u51FB\u300C\u4E0B\u8F7D\u56FE\u7247\u300D\u4FDD\u5B58\u5206\u4EAB\u56FE\uFF1B\u5BF9\u65B9\u7528\u626B\u7801\u5BFC\u5165\u6216\u76F4\u63A5\u8BC6\u522B\u4E8C\u7EF4\u7801\u5373\u53EF\u83B7\u5F97\u540C\u6B3E\u9635\u5BB9",
  team_share_download: "\u4E0B\u8F7D\u56FE\u7247",
  team_share_accent_color: "\u4E3B\u9898\u8272",
  team_share_download_done: "\u5206\u4EAB\u56FE\u5DF2\u4FDD\u5B58",
  team_share_download_failed: "\u56FE\u7247\u751F\u6210\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  team_share_copy_code: "\u590D\u5236\u9635\u5BB9\u7801",
  team_share_code_copied: "\u9635\u5BB9\u7801\u5DF2\u590D\u5236\uFF0C\u53EF\u76F4\u63A5\u7C98\u8D34\u7ED9\u5176\u4ED6\u73A9\u5BB6",
  team_share_code_generating: "\u9635\u5BB9\u7801\u751F\u6210\u4E2D\uFF0C\u8BF7\u7A0D\u5019\u518D\u8BD5",
  team_scan_paste: "\u7C98\u8D34\u526A\u8D34\u677F\u56FE\u7247",
  team_scan_paste_empty: "\u526A\u8D34\u677F\u4E2D\u6CA1\u6709\u56FE\u7247",
  team_scan_warnings_title: "\u8BC6\u522B\u8B66\u544A ({{num}})",
  team_scan_unrecognized: "\u672A\u8BC6\u522B",
  team_scan_confidence: "\u7F6E\u4FE1\u5EA6",
  team_scan_skill_count: "{{num}} \u6280\u80FD",
  calculator_expected_damage: "\u671F\u671B\u4F24\u5BB3 {{damage}}\uFF08{{percent}}% HP\uFF09",
  calculator_non_damage_skill: "\u975E\u653B\u51FB\u6280\u80FD",
  settings_event_speed: "\u4E8B\u4EF6\u5C55\u793A\u901F\u5EA6",
  settings_event_speed_desc: "\u63A7\u5236\u56DE\u5408\u6D6E\u52A8\u5F39\u7A97\u9010\u6761\u5C55\u793A\u4E8B\u4EF6\u7684\u95F4\u9694\uFF08\u5F53\u524D\uFF1A{{label}}\uFF09",
  settings_event_speed_slow: "\u6162\u901F\uFF081.2s/\u6761\uFF09",
  settings_event_speed_normal: "\u6B63\u5E38\uFF080.6s/\u6761\uFF09",
  settings_event_speed_fast: "\u5FEB\u901F\uFF080.2s/\u6761\uFF09",
  online_battle_switch: "\u6362\u4EBA",
  online_battle_switch_sheet_title: "\u9009\u62E9\u8981\u6362\u4E0A\u7684\u7CBE\u7075",
  online_battle_forced_switch_title: "\u9009\u62E9\u6362\u4E0A\u573A\u7CBE\u7075",
  online_battle_forced_switch_confirm: "\u786E\u8BA4\u6362\u4E0A",
  online_battle_team_status_my: "\u6211\u65B9\u961F\u4F0D\u72B6\u6001",
  online_battle_team_status_enemy: "\u654C\u65B9\u961F\u4F0D\u72B6\u6001",
  online_battle_pet_info: "\u7CBE\u7075\u8BE6\u60C5",
  win_home_battle_section: "\u5BF9\u6218",
  win_home_ai_battle_desc: "\u672C\u5730\u5F15\u64CE\u7ED3\u7B97\uFF0C\u968F\u673A AI \u5BF9\u624B",
  win_home_battle_records_desc: "\u672C\u5730\u5BF9\u5C40\u5386\u53F2\u4E0E\u7ED3\u6784\u5316\u6218\u62A5",
  win_home_no_team_guide: "\u8BF7\u5148\u5728\u961F\u4F0D\u9875\u521B\u5EFA",
  win_home_assistant_desc: "\u622A\u56FE\u8BC6\u522B\u9635\u5BB9\uFF0C\u6D6E\u7A97\u51FA\u62DB\u5EFA\u8BAE",
  win_home_msg_desc: "\u4E92\u52A8\u901A\u77E5\u3001\u79C1\u4FE1\u4E0E\u5B98\u65B9\u6D88\u606F",
  win_home_msg_unread_format: "{{count}} \u6761\u672A\u8BFB",
  win_home_msg_unread_format_one: "{{count}} \u6761\u672A\u8BFB",
  win_home_msg_unread_format_other: "{{count}} \u6761\u672A\u8BFB",
  win_home_msg_login_guide: "\u767B\u5F55\u540E\u67E5\u770B\u6D88\u606F",
  win_home_open_settings: "\u524D\u5F80\u8BBE\u7F6E",
  win_overlay_title: "\u6218\u6597\u6D6E\u5C42",
  win_overlay_hide: "\u9690\u85CF",
  win_overlay_my_side: "\u6211\u65B9",
  win_overlay_enemy_side: "\u654C\u65B9",
  win_overlay_close: "\u5173\u95ED",
  win_overlay_lineup_title: "\u9996\u53D1\u9009\u62E9",
  win_overlay_lineup_waiting: "\u7B49\u5F85\u8BC6\u522B\u7ED3\u679C\u2026",
  win_overlay_lineup_error: "\u8BC6\u522B\u5931\u8D25",
  win_overlay_lineup_error_with_reason: "\u8BC6\u522B\u5931\u8D25\uFF1A{{message}}",
  win_overlay_lineup_my: "\u6211\u65B9",
  win_overlay_lineup_enemy: "\u654C\u65B9",
  win_overlay_lineup_empty_slot: "\u7A7A",
  win_overlay_lineup_low_confidence: "\u4F4E\u7F6E\u4FE1\u731C\u6D4B\uFF0C\u53EF\u70B9\u9009\u5176\u4ED6\u69FD\u4F4D\u7EA0\u6B63",
  win_overlay_lineup_enemy_hidden: "\u654C\u65B9\u9635\u5BB9\u4E0D\u53EF\u89C1",
  win_overlay_lineup_analyze: "\u9635\u5BB9\u5206\u6790",
  win_overlay_lineup_confirm: "\u786E\u8BA4\u9996\u53D1",
  win_overlay_lineup_cancel: "\u53D6\u6D88",
  win_overlay_lineup_ai_advice: "AI \u5EFA\u8BAE\uFF1A{{text}}",
  win_overlay_lineup_confirmed_note: "\u5DF2\u786E\u8BA4\u9996\u53D1",
  win_overlay_lineup_analysis_na: "\u5206\u6790\u6682\u4E0D\u53EF\u7528\uFF0C\u53EF\u5148\u70B9\u9009\u9996\u53D1",
  win_overlay_who_first_title: "\u8C01\u5148\u624B\uFF1F",
  win_overlay_who_first_my_die: "\u6211\u65B9\u9635\u4EA1",
  win_overlay_who_first_enemy_die: "\u654C\u65B9\u9635\u4EA1",
  win_overlay_who_first_my: "\u6211\u65B9\u5148\u624B",
  win_overlay_who_first_enemy: "\u654C\u65B9\u5148\u624B",
  win_overlay_who_first_selected_note: "\u5DF2\u8BB0\u5F55\u5148\u624B\u9009\u62E9",
  win_overlay_tab_my: "\u2460\u6211\u65B9\u4F24\u5BB3",
  win_overlay_tab_enemy: "\u2461\u654C\u65B9\u914D\u7F6E",
  win_overlay_tab_static: "\u2462\u9759\u6001\u4FE1\u606F",
  win_overlay_tab_advice: "\u2463AI\u519B\u5E08",
  win_overlay_tab_hp: "\u2464\u8840\u91CF",
  win_overlay_no_skills_my: "\u6682\u65E0\u6211\u65B9\u6280\u80FD\u6570\u636E",
  win_overlay_no_skills_enemy: "\u6682\u65E0\u654C\u65B9\u6280\u80FD\u6570\u636E",
  win_overlay_skill_trailing: "\u5A01\u529B {{power}} \xB7 \u8017\u80FD {{cost}}",
  win_overlay_skill_predicted: "\u6700\u53EF\u80FD {{dmg}}\uFF08{{pct}}%\uFF09\xB7 \u8303\u56F4 {{min}}~{{max}}",
  win_overlay_skill_fixed_trailing: "\u4FEE\u6B63\u4F24\u5BB3 {{value}}",
  win_overlay_lives: "\u751F\u547D\u683C {{n}}",
  win_overlay_static_empty: "\u6682\u65E0\u9759\u6001\u4FE1\u606F\uFF08\u5BF9\u5C40\u65E9\u671F\uFF09",
  win_overlay_static_inference: "\u654C\u65B9\u914D\u7F6E\u63A8\u65AD",
  win_overlay_static_speed: "\u901F\u5EA6\u7EBF",
  win_overlay_speed_point: "{{side}} {{name}} \u901F\u5EA6 {{speed}}",
  win_overlay_static_best_play: "\u6211\u65B9\u6700\u4F18\u6253\u6CD5",
  win_overlay_advice_thinking: "\u5206\u6790\u4E2D\u2026",
  win_overlay_advice_empty: "AI \u5206\u6790\u672A\u5C31\u7EEA",
  win_overlay_advice_win_rate: "\u6211\u65B9\u80DC\u7387 {{pct}}%",
  win_overlay_advice_enemy_prediction: "\u654C\u65B9\u9884\u6D4B\uFF1A{{text}}",
  win_overlay_advice_tendency: "\u535A\u5F08\u503E\u5411\uFF1A{{text}}",
  win_overlay_advice_risk: "\u98CE\u9669\uFF1A{{text}}",
  win_overlay_hp_source_engine: "\u5F15\u64CE",
  win_overlay_hp_source_recognized: "\u8BC6\u522B",
  win_overlay_hp_source_manual: "\u4EBA\u5DE5",
  win_overlay_hp_source_pending: "\u5F85\u786E\u8BA4",
  win_overlay_weather_sunny: "\u6674",
  win_overlay_weather_rain: "\u96E8",
  win_overlay_weather_sand: "\u6C99",
  win_overlay_weather_snow: "\u96EA",
  win_overlay_phase_battle: "\u5BF9\u6218\u4E2D",
  win_overlay_phase_switch: "\u7B49\u5F85\u6362\u4EBA",
  win_overlay_phase_skill_reselect: "\u7B49\u5F85\u91CD\u9009\u6280\u80FD",
  win_overlay_phase_evolution: "\u7B49\u5F85\u8FDB\u5316\u9009\u62E9",
  win_overlay_phase_finished: "\u5DF2\u7ED3\u675F",
  win_overlay_settlement_my_win: "\u6211\u65B9\u80DC\u5229",
  win_overlay_settlement_enemy_win: "\u654C\u65B9\u80DC\u5229",
  win_overlay_ball_label: "\u52A9",
  win_overlay_end_battle_title: "\u7ED3\u675F\u5BF9\u5C40\uFF1F",
  win_overlay_end_battle_desc: "\u7ED3\u675F\u540E\u5C06\u505C\u6B62\u5F53\u524D\u5BF9\u5C40\u8BB0\u5F55",
  win_overlay_end_battle_continue: "\u7EE7\u7EED",
  win_overlay_end_battle_end: "\u7ED3\u675F",
  win_assistant_capture_window: "\u622A\u53D6\u76EE\u6807\u7A97\u53E3",
  win_assistant_capture_screen: "\u622A\u53D6\u6574\u5C4F",
  win_assistant_capturing: "\u622A\u53D6\u4E2D\u2026",
  win_assistant_capture_ok: "\u5DF2\u622A\u53D6\u300C{{title}}\u300D",
  win_assistant_capture_fail: "\u622A\u56FE\u5931\u8D25\uFF1A{{message}}",
  win_assistant_capture_meta: "{{title}}\uFF08{{width}}\xD7{{height}}\uFF09",
  win_assistant_target_process: "\u76EE\u6807\u8FDB\u7A0B\u540D",
  win_assistant_process_saved: "\u76EE\u6807\u8FDB\u7A0B\u5DF2\u4FDD\u5B58\uFF1A{{process}}",
  win_assistant_hotkey_label: "\u622A\u56FE\u70ED\u952E\uFF1A{{hotkey}}",
  win_assistant_scan_ocr_note: "\u622A\u56FE\u5DF2\u843D\u76D8\u5E76\u9884\u89C8\u3002OCR \u533A\u57DF\u8BC6\u522B\u4F9D\u8D56\u6218\u573A\u6807\u5B9A\u8D44\u4EA7\uFF08regions_*.json\uFF09\u4E0E\u8BC6\u522B\u670D\u52A1\uFF0C\u63A5\u901A\u540E\u53EF\u81EA\u52A8\u8BC6\u522B\u53CC\u65B9\u9635\u5BB9\u3002",
  win_scan_profile_label: "\u6807\u5B9A\u6863\u4F4D",
  win_scan_entry: "\u622A\u56FE\u8BC6\u522B",
  win_scan_profile_auto: "\u81EA\u52A8\u6863\u4F4D",
  win_scan_regions_loaded: "\u5DF2\u52A0\u8F7D {{file}}\uFF08{{count}} \u4E2A\u533A\u57DF\uFF09",
  win_scan_regions_loaded_one: "\u5DF2\u52A0\u8F7D {{file}}\uFF08{{count}} \u4E2A\u533A\u57DF\uFF09",
  win_scan_regions_loaded_other: "\u5DF2\u52A0\u8F7D {{file}}\uFF08{{count}} \u4E2A\u533A\u57DF\uFF09",
  win_scan_regions_empty: "{{file}} \u65E0\u533A\u57DF\u5B9A\u4E49",
  win_scan_regions_load_fail: "\u6807\u5B9A\u6863\u4F4D\u52A0\u8F7D\u5931\u8D25\uFF1A{{message}}",
  win_scan_regions_geometry_mismatch: "{{file}} \u4E0E\u5F53\u524D\u622A\u56FE\u5206\u8FA8\u7387 {{resolution}} \u4E0D\u5339\u914D\uFF08\u504F\u5DEE {{deviation}}\uFF09\uFF1A\u533A\u57DF\u6BD4\u4F8B\u53EF\u80FD\u9519\u4F4D\uFF0C\u8BC6\u522B\u7ED3\u679C\u4E0D\u53EF\u4FE1\uFF0C\u8BF7\u6309\u5F53\u524D\u5206\u8FA8\u7387\u6807\u5B9A",
  win_scan_assets_dir_missing: "\u672A\u81EA\u52A8\u5B9A\u4F4D\u5230 assets/config\uFF08\u6253\u5305\u6001\u968F\u5305\u8D44\u4EA7\u4E3A\u5DF2\u77E5\u5DEE\u8DDD\uFF1B\u5F00\u53D1\u673A\u8BF7\u4ECE\u9879\u76EE\u6839\u76EE\u5F55\u542F\u52A8\uFF09",
  win_scan_select_all: "\u5168\u9009",
  win_scan_select_none: "\u6E05\u7A7A",
  win_scan_recognize: "\u5F00\u59CB\u8BC6\u522B",
  win_scan_recognizing: "\u8BC6\u522B\u4E2D\u2026\uFF08{{done}}/{{total}}\uFF09",
  win_scan_no_selection: "\u8BF7\u5148\u52FE\u9009\u8BC6\u522B\u533A\u57DF",
  win_scan_source_missing: "\u5F53\u524D\u9884\u89C8\u65E0\u672C\u5730\u6587\u4EF6\u8DEF\u5F84\uFF0COCR \u4E0D\u53EF\u7528\uFF08\u8BF7\u4F7F\u7528\u622A\u56FE\u5165\u53E3\uFF09",
  win_scan_head_index_fail: "\u5934\u50CF\u7279\u5F81\u7D22\u5F15\u4E0D\u53EF\u7528\uFF1A{{message}}\uFF08\u5934\u50CF\u533A\u57DF\u4EC5\u6807\u8BB0\u5931\u8D25\uFF0C\u4E0D\u5F71\u54CD\u6587\u5B57\u8BC6\u522B\uFF09",
  win_scan_ocr_note: "\u622A\u56FE\u5DF2\u843D\u76D8\u5E76\u9884\u89C8\uFF1A\u6309\u5206\u8FA8\u7387\u81EA\u52A8\u5339\u914D\u6218\u573A\u6807\u5B9A\u6863\u4F4D\uFF08regions_*.json\uFF09\uFF0C\u6587\u5B57/\u6570\u5B57\u533A\u57DF\u8D70\u672C\u673A OCR\uFF08Python+Tesseract\uFF09\uFF0C\u5934\u50CF\u533A\u57DF\u8D70 pHash \u7279\u5F81\u515C\u5E95\u5339\u914D\uFF1B\u8BC6\u522B\u7CBE\u5EA6\u4EE5\u73B0\u6709\u80FD\u529B\u4E3A\u754C\u3002",
  win_scan_template_updated: "\u8BC6\u522B\u6A21\u677F\u5DF2\u70ED\u66F4 v{{version}}\uFF0C\u4E0B\u6B21\u8BC6\u522B\u751F\u6548",
  win_banner_turn_advanced: "\u6A2A\u5E45\u9A71\u52A8\uFF1A\u56DE\u5408\u63A8\u8FDB\u81F3 {{turn}}\uFF08{{mode}}\uFF09",
  win_banner_mode_both: "\u53CC\u4FA7\u52A8\u4F5C\u9F50",
  win_banner_mode_placeholder: "\u5360\u4F4D\u63A8\u8FDB",
  win_banner_turn_note: "\u6A2A\u5E45\u7F13\u51B2",
  win_banner_degraded: "\u955C\u50CF\u964D\u7EA7\uFF1A\u6A2A\u5E45\u4E0E\u5B9E\u51B5\u9519\u4F4D\uFF0C\u5DF2\u505C\u6B62\u63A8\u8FDB",
  win_scan_enemy_matching: "\u654C\u65B9\u914D\u7F6E\u5339\u914D\u4E2D\u2026",
  win_scan_enemy_match_title: "\u654C\u65B9\u914D\u7F6E\u5339\u914D\uFF08\u5E7F\u573A\u9635\u5BB9\u5E93\uFF09",
  win_scan_enemy_match_empty: "\u654C\u65B9\u9635\u5BB9\u4E0D\u53EF\u89C1\u6216\u672A\u547D\u4E2D\u6A21\u677F",
  win_scan_enemy_match_entry: "{{name}}\uFF1A{{detail}}\uFF08{{source}}\uFF09",
  win_scan_enemy_match_src_l1: "\u6574\u961F\u6A21\u677F",
  win_scan_enemy_match_src_l2: "\u5355\u7CBE\u7075\u9AD8\u9891",
  win_scan_enemy_match_src_fallback: "\u5E38\u89C1\u515C\u5E95",
  win_scan_debug_scene: "\u573A\u666F",
  win_scan_debug_scene_none: "\u672A\u81EA\u52A8\u8BC6\u522B",
  win_scan_debug_scene_auto: "\u81EA\u52A8\u8BC6\u522B\u573A\u666F",
  win_scan_debug_scene_detecting: "\u8BC6\u522B\u4E2D\u2026",
  win_scan_debug_scene_hint: "\u6309\u6280\u80FD\u680F OCR \u4E92\u65A5\u4FE1\u53F7\u81EA\u52A8\u5224\u5B9A\u573A\u666F\uFF08\u5BF9\u6218 4/7 \u6280\u80FD / \u9996\u53D1\uFF09",
  win_scan_debug_tier: "\u6BB5\u4F4D",
  win_scan_tier_master_above: "\u5927\u5E08\u4EE5\u4E0A\uFF08\u654C\u65B9\u53EF\u89C1\uFF09",
  win_scan_tier_master_below: "\u5927\u5E08\u4EE5\u4E0B\uFF08\u654C\u65B9\u4E0D\u53EF\u89C1\uFF09",
  win_scan_tier_unknown: "\u672A\u77E5",
  win_scan_debug_phase: "\u9636\u6BB5",
  win_scan_debug_phase_idle: "\u7A7A\u95F2",
  win_scan_debug_phase_recognizing: "\u8BC6\u522B\u4E2D\u2026",
  win_scan_debug_phase_done: "\u8BC6\u522B\u5B8C\u6210",
  win_scan_debug_success: "\u533A\u57DF\u6210\u529F",
  win_scan_field_frame_skip: "\u5E27\u65E0\u53D8\u5316\uFF08dHash \u5E27\u5DEE\u8DF3\u5E27\uFF09\uFF0C\u5DF2\u590D\u7528\u4E0A\u6B21\u6218\u573A\u8BC6\u522B\u7ED3\u679C",
  win_scan_field_active: "\u6211\u65B9\u573A\u4E0A\uFF1A{{my}}\uFF0C\u654C\u65B9\u573A\u4E0A\uFF1A{{enemy}}",
  win_scan_field_roster_slot: "\u9635\u5BB9\u7B2C {{num}} \u53EA",
  win_scan_field_hp: "HP\uFF1A\u6211\u65B9 {{my}}\u3000\u654C\u65B9 {{enemy}}%",
  win_scan_field_skills: "\u6280\u80FD\uFF1A{{skills}}",
  win_scan_field_skill_slot: "\u6280\u80FD{{num}}",
  win_scan_field_push: "\u63A8\u9001\u6D6E\u7A97\u955C\u50CF",
  win_scan_field_push_ok: "\u5DF2\u63A8\u9001\u6D6E\u7A97\u955C\u50CF",
  win_overlay_lineup_low_confidence_badge: "\u4F4E\u7F6E\u4FE1",
  win_overlay_lineup_random_slot: "\u968F\u673A",
  win_assistant_auto_started: "\u81EA\u52A8\u8BB0\u5F55\u5DF2\u5F00\u542F",
  win_assistant_auto_stopped: "\u81EA\u52A8\u8BB0\u5F55\u5DF2\u505C\u6B62",
  win_assistant_geometry_mismatch: "\u622A\u56FE\u5206\u8FA8\u7387 {{resolution}} \u4E0E\u6807\u5B9A\u6863\u4F4D\u4E0D\u5339\u914D\uFF08\u6700\u8FD1\u6863 {{file}}\uFF0C\u504F\u5DEE {{deviation}}\uFF09\uFF1A\u5224\u5B9A\u4E0D\u53EF\u4FE1\uFF0C\u5DF2\u6682\u505C\u8BC6\u522B\uFF1B\u8BF7\u5728\u6807\u5B9A\u9875\u6309\u5F53\u524D\u5206\u8FA8\u7387\u6807\u5B9A\uFF0C\u6216\u6539\u7528\u6807\u5B9A\u6E05\u5355\u5DF2\u6536\u5F55\u7684\u5206\u8FA8\u7387",
  win_assistant_auto_settled: "\u5BF9\u5C40\u6536\u5C3E\uFF1A{{result}}\uFF0C\u5DF2\u5199\u5165\u5386\u53F2",
  win_assistant_auto_result_win: "\u80DC",
  win_assistant_auto_result_loss: "\u8D1F",
  win_assistant_auto_result_draw: "\u5E73",
  win_assistant_auto_history_failed: "\u5BF9\u5C40\u5386\u53F2\u5199\u5165\u5931\u8D25\uFF1A{{message}}",
  win_assistant_auto_state: "\u81EA\u52A8\u8BB0\u5F55",
  win_assistant_auto_state_on: "\u8FD0\u884C\u4E2D",
  win_assistant_auto_state_off: "\u505C\u6B62",
  win_assistant_auto_toggle: "\u542F\u505C\u81EA\u52A8\u8BB0\u5F55\uFF08\u70ED\u952E\u540C\u6548\uFF09",
  win_assistant_auto_phase: "\u9636\u6BB5 {{phase}}",
  win_assistant_auto_team_my: "\u6211\u65B9\u961F\u4F0D",
  win_assistant_auto_team_enemy: "\u654C\u65B9\u961F\u4F0D",
  win_scan_export_title: "\u8BC6\u522B\u7ED3\u679C\u5EFA\u961F\uFF08\u6211\u65B9\u9635\u5BB9\uFF09",
  win_scan_export_slot_empty: "\uFF08\u672A\u8BC6\u522B\u5230\uFF09",
  win_scan_export_hint: "\u52FE\u9009\u8981\u5BFC\u5165\u7684\u69FD\u4F4D\uFF1B\u8BC6\u522B\u540D\u9700\u547D\u4E2D\u56FE\u9274\u624D\u4F1A\u5BFC\u5165\uFF0C\u672A\u547D\u4E2D\u5BFC\u4E3A\u7A7A\u69FD\u3002",
  win_scan_export_confirm: "\u786E\u8BA4\u5BFC\u5165\u5EFA\u961F",
  win_scan_export_done: "\u5DF2\u5BFC\u5165 {{num}} \u53EA\u5230\u7F16\u8F91\u9875",
  win_scan_export_no_match: "\u52FE\u9009\u69FD\u4F4D\u5747\u672A\u547D\u4E2D\u56FE\u9274\uFF0C\u65E0\u53EF\u5BFC\u5165\u7CBE\u7075",
  win_assistant_back_to_assistant: "\u8FD4\u56DE\u6218\u6597\u52A9\u624B",
  win_assistant_hotkey_enabled: "\u70ED\u952E\u5DF2\u542F\u7528\uFF1A{{hotkey}}",
  win_assistant_hotkey_disabled: "\u70ED\u952E\u5DF2\u5173\u95ED",
  win_assistant_hotkey_fail: "\u70ED\u952E\u6CE8\u518C\u5931\u8D25\uFF1A{{message}}",
  win_assistant_hotkey_on: "\u70ED\u952E\u5DF2\u5F00\u542F",
  win_assistant_hotkey_off: "\u70ED\u952E\u5DF2\u5173\u95ED",
  win_assistant_onboard_title: "\u542F\u7528\u60AC\u6D6E\u6218\u6597\u52A9\u624B",
  win_assistant_onboard_desc: "\u684C\u9762\u7AEF\u65E0\u9700\u7CFB\u7EDF\u60AC\u6D6E\u7A97\u6743\u9650\uFF1A\u786E\u8BA4\u76EE\u6807\u8FDB\u7A0B\u3001\u5F00\u542F\u5168\u5C40\u622A\u56FE\u70ED\u952E\uFF1B\u60AC\u6D6E\u7403\u968F\u5E94\u7528\u5E38\u9A7B\u5C4F\u5E55\u53F3\u4FA7\uFF0C\u70B9\u5B83\u4E00\u6B21\u5373\u81EA\u52A8\u8DDF\u5C40\u5230\u5BF9\u5C40\u7ED3\u675F\u3002",
  win_assistant_onboard_step1: "\u786E\u8BA4\u76EE\u6807\u8FDB\u7A0B",
  win_assistant_onboard_step2: "\u5F00\u542F\u5168\u5C40\u622A\u56FE\u70ED\u952E",
  win_assistant_onboard_step3: "\u663E\u793A\u60AC\u6D6E\u7403",
  win_assistant_onboard_process_hint: "\u6309\u76EE\u6807\u6E38\u620F\u8FDB\u7A0B\u540D\u622A\u53D6\u7A97\u53E3\u5BA2\u6237\u533A",
  win_assistant_onboard_hotkey_hint: "\u6E38\u620F\u5185\u4E00\u952E\u622A\u53D6\u76EE\u6807\u7A97\u53E3",
  win_assistant_onboard_launch: "\u663E\u793A\u60AC\u6D6E\u7403",
  win_assistant_onboard_ball_visible: "\u60AC\u6D6E\u7403\u5DF2\u5728\u5C4F\u4E0A",
  win_assistant_onboard_ball_missing: "\u672A\u68C0\u6D4B\u5230\u60AC\u6D6E\u7403\uFF0C\u70B9\u5DE6\u4FA7\u6309\u94AE\u663E\u793A",
  win_assistant_onboard_ball_hint: "\u70B9\u60AC\u6D6E\u7403\u4E00\u6B21 = \u81EA\u52A8\u8DDF\u5C40\u5230\u5BF9\u5C40\u7ED3\u675F\uFF1B\u5BF9\u5C40\u4E2D\u518D\u70B9\u4E00\u6B21 = \u63D0\u524D\u7ED3\u675F",
  win_assistant_onboard_ball_fail: "\u663E\u793A\u60AC\u6D6E\u7403\u5931\u8D25\uFF1A{{message}}",
  win_assistant_onboard_done: "\u5B8C\u6210",
  win_assistant_onboard_finished_title: "\u5F15\u5BFC\u5B8C\u6210",
  win_assistant_onboard_finished_hint: "\u70B9\u5C4F\u5E55\u53F3\u4FA7\u7684\u60AC\u6D6E\u7403\u5F00\u59CB\u8DDF\u5C40\uFF1B\u5BF9\u5C40\u4E2D\u518D\u70B9\u4E00\u6B21\u5373\u7ED3\u675F",
  win_gateway_group: "\u670D\u52A1\u5668 / \u7F51\u5173",
  win_gateway_desc: "\u914D\u7F6E\u5E73\u53F0\u670D\u52A1\u5668\u540E\u53EF\u4F7F\u7528\u5728\u7EBF\u5BF9\u6218\u3001\u6D88\u606F\u793E\u4EA4\u7B49\u5728\u7EBF\u670D\u52A1\uFF1B\u672A\u914D\u7F6E\u65F6\u4FDD\u6301\u7EAF\u79BB\u7EBF\u53EF\u7528\u3002",
  win_gateway_status_label: "\u5F53\u524D\u72B6\u6001",
  win_gateway_status_configured: "\u5DF2\u8FDE\u63A5 {{url}}",
  win_gateway_status_not_configured: "\u672A\u914D\u7F6E\uFF08\u79BB\u7EBF\u6A21\u5F0F\uFF0C\u672C\u5730\u6570\u636E\u53EF\u7528\uFF09",
  win_gateway_status_probing: "\u63A2\u6D4B\u4E2D\u2026",
  win_gateway_status_online: "\u5DF2\u8FDE\u63A5 {{url}}\uFF08{{latency}}ms\uFF09",
  win_gateway_status_offline: "\u65E0\u6CD5\u8FDE\u901A {{url}}\uFF08\u79BB\u7EBF\u6A21\u5F0F\uFF0C\u672C\u5730\u6570\u636E\u53EF\u7528\uFF09",
  win_gateway_url_label: "\u670D\u52A1\u5668\u5730\u5740",
  win_gateway_url_placeholder: "\u5982 https://loyshowdown.com",
  win_gateway_apply: "\u5E94\u7528",
  win_gateway_applied: "\u5DF2\u5E94\u7528\u670D\u52A1\u5668\u914D\u7F6E\uFF1A{{url}}",
  win_gateway_test: "\u6D4B\u8BD5\u8FDE\u63A5",
  win_gateway_testing: "\u6D4B\u8BD5\u4E2D\u2026",
  win_gateway_test_ok: "\u8FDE\u63A5\u6210\u529F\uFF08{{latency}} ms\uFF09",
  win_gateway_test_fail: "\u8FDE\u63A5\u5931\u8D25\uFF1A{{message}}",
  win_gateway_invalid_url: "\u5730\u5740\u65E0\u6548\uFF1A\u9700\u4EE5 http(s):// \u5F00\u5934\u7684\u5B8C\u6574\u5730\u5740",
  win_gateway_disconnect: "\u65AD\u5F00\u8FDE\u63A5",
  win_gateway_disconnected: "\u5DF2\u65AD\u5F00\uFF0C\u56DE\u5230\u79BB\u7EBF\u6A21\u5F0F",
  win_gateway_retest: "\u91CD\u6D4B",
  win_gateway_retesting: "\u91CD\u6D4B\u4E2D\u2026",
  win_gateway_offline_hint: "\u65E0\u6CD5\u8FDE\u901A\uFF0C\u8BF7\u68C0\u67E5\u670D\u52A1\u5668\u5730\u5740\u6216\u91CD\u6D4B",
  win_assistant_hotkey_toggle_desc: "\u542F\u7528\u540E\u6309\u5FEB\u6377\u952E\u4E00\u952E\u622A\u53D6\u76EE\u6807\u6E38\u620F\u7A97\u53E3",
  win_assistant_hotkey_combo: "\u5FEB\u6377\u952E\u7EC4\u5408",
  win_assistant_hotkey_modify: "\u4FEE\u6539",
  win_assistant_hotkey_record_title: "\u5F55\u5236\u5FEB\u6377\u952E",
  win_assistant_hotkey_record_hint: "\u8BF7\u6309\u4E0B\u5FEB\u6377\u952E\u7EC4\u5408\uFF08\u5982 Ctrl+Shift+F9\uFF09\u2026",
  win_assistant_hotkey_record_captured: "\u5DF2\u6355\u83B7\uFF1A\u53EF\u4FDD\u5B58\uFF0C\u6216\u7EE7\u7EED\u6309\u952E\u4FEE\u6539",
  win_assistant_hotkey_record_need_modifier: "\u81F3\u5C11\u9700\u8981\u4E00\u4E2A\u4FEE\u9970\u952E\uFF08Ctrl/Alt/Shift/Win\uFF09",
  win_assistant_hotkey_record_cancel: "\u53D6\u6D88",
  win_assistant_hotkey_record_reset: "\u91CD\u5F55",
  win_assistant_hotkey_record_save: "\u4FDD\u5B58",
  win_daily_coins_toast: "\u6BCF\u65E5\u767B\u5F55\u5956\u52B1 +{{amount}} \u6D1B\u5955\u5E01",
  article_detail_report_todo: "\u4E3E\u62A5\u529F\u80FD\u5F00\u53D1\u4E2D\uFF0C\u656C\u8BF7\u671F\u5F85",
  game_term_jini: "\u7CBE\u7075",
  game_term_jinies: "\u7CBE\u7075\u4EEC",
  game_term_roco: "\u6D1B\u514B",
  game_term_rocos: "\u6D1B\u514B\u4EEC",
  game_term_carosia: "\u5361\u6D1B\u897F\u4E9A",
  game_term_class: "\u804C\u4E1A",
  game_term_matchup: "\u514B\u5236\u5173\u7CFB",
  game_term_lineup: "\u9635\u5BB9",
  game_term_party: "\u961F\u4F0D",
  game_term_lead_off: "\u9996\u53D1",
  game_term_bloodline: "\u8840\u8109",
  game_term_catch: "\u6355\u6349",
  game_term_train: "\u57F9\u517B",
  game_term_turn_based: "\u56DE\u5408\u5236",
  web_session_expired_toast: "\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55",
  web_tester_permission_toast: "\u60A8\u5DF2\u83B7\u53D6\u6D4B\u8BD5\u6743\u9650\uFF1A\u6570\u636E\u67E5\u8BE2\u3001\u6218\u6597\u52A9\u624B\u7B49\u7070\u5EA6\u529F\u80FD\u5DF2\u89E3\u9501",
  web_email_bind_reminder_toast: "\u8BF7\u5C3D\u5FEB\u7ED1\u5B9A\u90AE\u7BB1\uFF1A\u90AE\u7BB1\u5C06\u4F5C\u4E3A\u540E\u7EED\u767B\u5F55\u51ED\u8BC1\uFF0C\u53EF\u524D\u5F80\u300C\u8BBE\u7F6E\u300D\u5B8C\u6210\u7ED1\u5B9A",
  self_battle_panel_title: "{{side}}\u64CD\u4F5C\uFF08{{pet}}\uFF09",
  self_battle_action_skill: "\u6280\u80FD",
  self_battle_action_switch: "\u6362\u4EBA",
  self_battle_resonance: "\u5171\u9E23",
  self_battle_resonance_on: "\u5171\u9E23\uFF08\u5F00\uFF09",
  self_battle_skill_power_cost: "\u5A01:{{power}} \u8017:{{cost}}",
  self_battle_skill_cost_drop: "\u5A01:{{power}} \u8017:{{from}}\u2192{{to}}",
  self_battle_advice_empty: "\u5F15\u64CE\u6682\u672A\u7ED9\u51FA\u5EFA\u8BAE\uFF08\u65E0\u53EF\u5408\u6CD5\u52A8\u4F5C\uFF09",
  self_battle_choice_light: "\u660E",
  self_battle_choice_dark: "\u6697",
  self_battle_choice_light_desc: "\u660E\u5206\u652F\u6548\u679C",
  self_battle_choice_dark_desc: "\u6697\u5206\u652F\u6548\u679C",
  self_battle_switch_target: "{{name}} HP:{{hp}}/{{max}}",
  self_battle_no_switch: "\u65E0\u53EF\u6362\u7CBE\u7075",
  self_battle_stat_attack: "\u7269\u653B",
  self_battle_stat_magic_attack: "\u9B54\u653B",
  self_battle_stat_defense: "\u7269\u9632",
  self_battle_stat_magic_defense: "\u9B54\u9632",
  self_battle_stat_speed: "\u901F\u5EA6",
  self_battle_stats_title: "\u516D\u7EF4\u6570\u503C",
  self_battle_stats_type_header: "\u5C5E",
  self_battle_permanent_suffix: "\uFF08\u6C38\u4E45\uFF09",
  self_battle_ov_power: "\u5A01{{v}}",
  self_battle_ov_cost: "\u8017{{v}}",
  self_battle_ov_hits: "\u8FDE{{v}}",
  self_battle_moe: "\u840C\u5316{{num}}",
  self_battle_priority: "\u5148\u624B{{v}}",
  self_battle_no_effects: "\u65E0\u6548\u679C",
  self_battle_effects_title: "\u6548\u679C\u603B\u89C8",
  self_battle_log_title: "\u56DE\u5408\u65E5\u5FD7",
  self_battle_log_empty: "\u6267\u884C\u56DE\u5408\u540E\uFF0C\u7ED3\u7B97\u8BE6\u60C5\u5C06\u5728\u6B64\u663E\u793A",
  self_battle_log_pre: "\u5F00\u5C40\u51C6\u5907",
  self_battle_turn_n: "\u56DE\u5408 {{num}}",
  self_battle_log_count: "\u65E5\u5FD7 {{num}} \u6761",
  self_battle_ai_advisor: "\u{1F916} AI \u519B\u5E08",
  self_battle_ai_analyzing: "\u{1F916} \u5206\u6790\u4E2D\u2026",
  self_battle_export: "\u{1F4CB} \u5BFC\u51FA",
  self_battle_replay: "\u23EA \u56DE\u653E",
  self_battle_log_select: "\u2610 \u9009\u62E9\u65E5\u5FD7",
  self_battle_log_select_done: "\u2611 \u5B8C\u6210\u9009\u62E9",
  self_battle_reset: "\u21BB \u91CD\u7F6E",
  self_battle_bug_report: "\u{1F41E} Bug \u4E0A\u62A5",
  self_battle_replaying_suffix: "\uFF08\u56DE\u653E\uFF09",
  self_battle_weather_label: "\u5929\u6C14: {{weather}}",
  self_battle_weather_none: "\u65E0\u5929\u6C14",
  self_battle_weather_snow: "\u96EA\u5929",
  self_battle_weather_sandstorm: "\u6C99\u66B4",
  self_battle_weather_rain: "\u96E8\u5929",
  self_battle_weather_thunder: "\u96F7\u9E23",
  self_battle_home_label: "\u4E3B\u573A:{{side}}",
  self_battle_home_unset: "\u672A\u8BBE\u5B9A",
  self_battle_lives_line: "\u961F\u4F0D1\u547D\u683C:{{l1}} | \u961F\u4F0D2\u547D\u683C:{{l2}}",
  self_battle_result_winner: "\u5BF9\u5C40\u7ED3\u675F\uFF01\u80DC\u8005: {{side}}",
  self_battle_result_draw: "\u5BF9\u5C40\u7ED3\u675F\uFF01\u5E73\u5C40",
  self_battle_side_lives: "{{side}}\uFF08\u751F\u547D\u683C {{lives}}\uFF09",
  self_battle_no_active_pet: "{{side}} \u5DF2\u65E0\u51FA\u6218\u7CBE\u7075",
  self_battle_roster_title: "\u573A\u4E0A\u9635\u5BB9",
  self_battle_execute: "\u6267\u884C\u56DE\u5408",
  self_battle_await_import: "\u5F85\u5BFC\u5165\u9635\u5BB9",
  self_battle_magic_title: "\u5171\u9E23\u9B54\u6CD5\uFF1A{{name}}",
  self_battle_magic_configured: "\u5171\u9E23\u9B54\u6CD5\u5DF2\u914D\u7F6E",
  self_battle_import_placeholder: "\u7C98\u8D34{{side}}\u9635\u5BB9\u7801..",
  self_battle_importing: "\u5BFC\u5165\u4E2D\u2026",
  self_battle_import_both: "\u5BFC\u5165\u53CC\u65B9\u9635\u5BB9\u7801",
  self_battle_pick_from_saved: "\u4ECE\u5DF2\u6709\u9635\u5BB9\u9009\u62E9",
  self_battle_pick_team: "{{side}}\u9635\u5BB9",
  self_battle_quick_fill: "\u26A1 \u5FEB\u901F\u586B\u5145",
  self_battle_quick_fill_hint: "\u4F7F\u7528\u4E0A\u5C40\u53CC\u65B9\u9635\u5BB9",
  self_battle_home_side: "\u4E3B\u573A\u65B9",
  self_battle_home_side_hint: "\u4E3B\u573A\u65B9\u5728\u56DE\u5408\u672B\u5148\u7ED3\u7B97\u7279\u6027\u4E0E\u72B6\u6001\u6548\u679C",
  self_battle_replay_last_turns: "\u91CD\u6F14\u4E0A\u5C40\uFF08\u53EA\u8BFB\u56DE\u653E \xB7 {{num}}\u56DE\u5408\uFF09",
  self_battle_replay_last: "\u91CD\u6F14\u4E0A\u5C40\uFF08\u53EA\u8BFB\u56DE\u653E\uFF09",
  self_battle_start: "\u5F00\u59CB\u5BF9\u5C40",
  self_battle_starter_title: "{{side}}\u9996\u53D1\u7CBE\u7075",
  self_battle_starter_stats: "HP:{{hp}} \u901F:{{speed}}",
  self_battle_trait_prefix: "\u7279\u6027\uFF1A{{name}}",
  self_battle_confirm_starter: "\u786E\u8BA4\u9996\u53D1\uFF0C\u5F00\u59CB\u5BF9\u6218",
  self_battle_no_saved_teams: "\u6682\u65E0\u5DF2\u4FDD\u5B58\u7684\u961F\u4F0D\uFF0C\u8BF7\u5148\u5728\u5C0F\u961F\u9875\u521B\u5EFA",
  self_battle_team_slot_count: "{{name}}\uFF08{{num}}/6 \u53EA\uFF09",
  battle_view_preemptive: "\u5148\u5236{{v}}",
  battle_view_moe_badge: "\u840C\u5316\xD7{{num}}",
  battle_view_evolution_chain: "\u8FDB\u5316\u94FE",
  battle_view_concealed: "\u9690\u85CF",
  battle_view_disguised: "\u4F2A\u88C5",
  battle_view_natural_round: "\u81EA\u7136\u56DE\u5408 {{num}}",
  battle_view_weather_label: "\u5929\u6C14 {{weather}}",
  battle_view_weather_left: "\uFF08\u5269 {{num}} \u56DE\u5408\uFF09",
  battle_view_devotion: "\u5949\u732E\xB7{{label}}\xD7{{num}}",
  battle_view_resonance_left: "\u5171\u9E23\u5269 {{num}}",
  battle_view_resonance_cooldown: "\u5171\u9E23\u51B7\u5374 {{num}} \u56DE\u5408",
  battle_view_nature: "\u6027\u683C {{name}}",
  battle_view_trait: "\u7279\u6027{{name}}",
  battle_view_home: "\u4E3B\u573A",
  battle_view_away: "\u5BA2\u573A",
  battle_view_fainted_paren: "\uFF08\u9635\u4EA1\uFF09",
  battle_view_energy: "\u80FD\u91CF {{num}}/{{cap}}",
  battle_view_hp_percent: "HP {{hp}} / {{max}}\uFF08{{pct}}%\uFF09",
  battle_view_fainted: "\u9635\u4EA1",
  battle_view_in_battle: "\u51FA\u6218",
  enemy_profile_archetype_speedControl: "\u901F\u5EA6\u63A7\u5236",
  enemy_profile_archetype_stall: "\u6D88\u8017",
  enemy_profile_archetype_weather: "\u5929\u6C14",
  enemy_profile_archetype_balanced: "\u5747\u8861",
  enemy_profile_role_sweeper: "\u6E05\u573A\u624B",
  enemy_profile_role_wall: "\u5766\u514B",
  enemy_profile_role_support: "\u8F85\u52A9",
  enemy_profile_role_pivot: "\u4E2D\u8F6C",
  enemy_profile_loading: "\u6B63\u5728\u5339\u914D\u654C\u65B9\u9635\u5BB9\u6A21\u677F...",
  enemy_profile_not_indexed: "\u654C\u65B9\u9635\u5BB9\u5C1A\u672A\u88AB\u793E\u533A\u6A21\u677F\u5E93\u6536\u5F55",
  enemy_profile_title: "\u654C\u65B9\u9635\u5BB9\u6218\u7565\u753B\u50CF",
  enemy_profile_archetype_label: "\u9635\u5BB9\u539F\u578B",
  enemy_profile_threat_title: "\u5A01\u80C1\u4F18\u5148\u7EA7",
  enemy_profile_roles_title: "\u5173\u952E\u89D2\u8272",
  enemy_profile_lead_title: "\u9996\u53D1\u503E\u5411\uFF08\u793E\u533A\u6570\u636E\uFF09",
  enemy_profile_source: "\u6570\u636E\u6765\u6E90\uFF1A\u793E\u533A\u9635\u5BB9\u6A21\u677F\u5E93",
  data_proposal_field_description: "\u63CF\u8FF0",
  data_proposal_field_primary_type: "\u4E3B\u5C5E\u6027",
  data_proposal_field_secondary_type: "\u526F\u5C5E\u6027",
  data_proposal_field_hp: "\u751F\u547D\u79CD\u65CF\u503C",
  data_proposal_field_attack: "\u7269\u653B\u79CD\u65CF\u503C",
  data_proposal_field_magic_attack: "\u9B54\u653B\u79CD\u65CF\u503C",
  data_proposal_field_defense: "\u7269\u9632\u79CD\u65CF\u503C",
  data_proposal_field_magic_defense: "\u9B54\u9632\u79CD\u65CF\u503C",
  data_proposal_field_speed: "\u901F\u5EA6\u79CD\u65CF\u503C",
  data_proposal_field_trait_name: "\u7279\u6027\u540D\u79F0",
  data_proposal_field_trait_description: "\u7279\u6027\u63CF\u8FF0",
  data_proposal_field_sprite_url: "\u7ACB\u7ED8 URL",
  data_proposal_field_icon_url: "\u56FE\u6807 URL",
  data_proposal_field_bwiki_link: "Bwiki \u94FE\u63A5",
  data_proposal_field_evolve_level: "\u8FDB\u5316\u7B49\u7EA7",
  data_proposal_field_evolve_condition: "\u8FDB\u5316\u6761\u4EF6",
  data_proposal_field_type: "\u5C5E\u6027",
  data_proposal_field_category: "\u5206\u7C7B",
  data_proposal_field_usage: "\u4F7F\u7528\u65B9\u5F0F",
  data_proposal_field_cost_base: "\u57FA\u7840\u80FD\u8017",
  data_proposal_field_cost_turn_reduction: "\u6BCF\u56DE\u5408\u51CF\u8017",
  data_proposal_field_power_value: "\u5A01\u529B\u6570\u503C",
  data_proposal_field_power_description: "\u5A01\u529B\u63CF\u8FF0",
  data_proposal_field_max_hits: "\u8FDE\u51FB\u6B21\u6570",
  data_proposal_field_priority: "\u5148\u624B\u7B49\u7EA7",
  data_proposal_field_skill_description: "\u6280\u80FD\u63CF\u8FF0",
  data_proposal_field_defense_damage_reduction: "\u51CF\u4F24\u6BD4\u7387",
  data_proposal_field_counter_type: "\u5E94\u5BF9\u7C7B\u578B",
  data_proposal_field_counter_damage_multiplier: "\u5E94\u5BF9\u4F24\u5BB3\u500D\u7387",
  data_proposal_field_has_effects: "\u662F\u5426\u6709\u989D\u5916\u6548\u679C",
  data_proposal_field_transmission: "\u4F20\u52A8\u503C",
  data_proposal_field_is_combo: "\u662F\u5426\u8FDE\u51FB",
  data_proposal_field_is_interrupt: "\u662F\u5426\u6253\u65AD",
  data_proposal_field_is_charge_skill: "\u662F\u5426\u84C4\u529B",
  data_proposal_target_missing: "\u672A\u5339\u914D\u5230\u672C\u5730\u76EE\u6807\u6570\u636E\uFF0C\u539F\u503C\u7559\u7A7A\uFF08\u63D0\u4EA4\u540E\u7531\u5BA1\u6838\u4FA7\u6838\u5BF9\uFF09\u3002",
  data_proposal_field_changes_hint: "\uFF08\u5B57\u6BB5\u540D\u9650\u5B9A\u53EF\u63D0\u6848\u96C6\u5408\uFF0C\u6807\u8BC6\u5B57\u6BB5\u4E0D\u53EF\u4FEE\u6539\uFF09",
  data_proposal_old_value_title: "\u539F\u503C\u7531\u672C\u5730\u76EE\u6807\u6570\u636E\u81EA\u52A8\u63A8\u5BFC\uFF0C\u4E0D\u53EF\u7F16\u8F91",
  common_resend_code: "\u91CD\u65B0\u83B7\u53D6",
  common_go_login: "\u524D\u5F80\u767B\u5F55",
  common_delete: "\u5220\u9664",
  back_to_top: "\u56DE\u5230\u9876\u90E8",
  common_edit: "\u7F16\u8F91",
  common_sending: "\u53D1\u9001\u4E2D\u2026",
  common_blocked_toast: "\u5DF2\u52A0\u5165\u9ED1\u540D\u5355",
  common_operation_failed: "\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  common_delete_failed: "\u5220\u9664\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  common_copy_failed: "\u590D\u5236\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5",
  common_draft_badge: "\u8349\u7A3F",
  common_clipboard_copy_manual_title: "\u590D\u5236\u5931\u8D25\uFF0C\u8BF7\u624B\u52A8\u590D\u5236",
  common_clipboard_copy_manual_desc: "\u6D4F\u89C8\u5668\u5B89\u5168\u9650\u5236\u963B\u6B62\u4E86\u81EA\u52A8\u590D\u5236\uFF0C\u8BF7\u4F7F\u7528 Ctrl+C \u624B\u52A8\u590D\u5236\u4E0B\u65B9\u5185\u5BB9\uFF1A",
  common_clipboard_paste_title: "\u8BF7\u7C98\u8D34\u5185\u5BB9",
  common_clipboard_paste_desc: "\u6D4F\u89C8\u5668\u5B89\u5168\u9650\u5236\u963B\u6B62\u4E86\u81EA\u52A8\u8BFB\u53D6\uFF0C\u8BF7\u4F7F\u7528 Ctrl+V \u7C98\u8D34\uFF1A",
  comment_delete_aria: "\u5220\u9664\u8BE5\u8BC4\u8BBA",
  comment_replying_prefix: "\u6B63\u5728\u56DE\u590D @{{name}}",
  comment_reply_placeholder: "\u56DE\u590D @{{name}}...",
  comment_cancel_reply_aria: "\u53D6\u6D88\u56DE\u590D",
  comment_reply_count: "\u5171 {{num}} \u6761\u56DE\u590D",
  comment_block_confirm: "\u62C9\u9ED1 {{name}} \u540E\uFF0C\u5BF9\u65B9\u53D1\u5E03\u7684\u9635\u5BB9\u5C06\u4E0D\u518D\u51FA\u73B0\u5728\u5E7F\u573A\u3002\n\n\u786E\u5B9A\u8981\u62C9\u9ED1\u8BE5\u7528\u6237\u5417\uFF1F",
  comment_view_reply_title: "\u67E5\u770B\u56DE\u590D\u8BE6\u60C5",
  comment_thread_title: "\u8BC4\u8BBA\u56DE\u590D",
  dex_comment_block_confirm: "\u786E\u5B9A\u5C06 {{name}} \u52A0\u5165\u9ED1\u540D\u5355\u5417\uFF1F",
  dex_comment_unknown_user: "\u672A\u77E5\u7528\u6237",
  dex_comment_input_placeholder: "\u5199\u4E0B\u4F60\u7684\u8BC4\u8BBA\u2026",
  dex_comment_loading: "\u8BC4\u8BBA\u52A0\u8F7D\u4E2D\u2026",
  dex_comment_empty: "\u6682\u65E0\u8BC4\u8BBA\uFF0C\u6765\u62A2\u6C99\u53D1\u5427",
  dex_comment_send_failed: "\u8BC4\u8BBA\u53D1\u9001\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
  interaction_login_confirm: "\u767B\u5F55\u540E{{action}}\n\n\u533F\u540D\u7528\u6237\u53EF\u6D4F\u89C8{{target}}\uFF0C{{action}}\u9700\u8981\u767B\u5F55\u8D26\u53F7\u3002\n\n\u70B9\u51FB\u300C\u786E\u5B9A\u300D\u524D\u5F80\u767B\u5F55\u3002",
  interaction_action_comment: "\u8BC4\u8BBA",
  interaction_action_like: "\u70B9\u8D5E",
  interaction_action_dislike: "\u70B9\u8E29",
  interaction_action_reply: "\u56DE\u590D",
  interaction_action_report: "\u4E3E\u62A5",
  interaction_action_block: "\u62C9\u9ED1",
  interaction_target_comments: "\u8BC4\u8BBA",
  interaction_target_article: "\u6587\u7AE0\u8BE6\u60C5",
  interaction_target_comment_thread: "\u8BC4\u8BBA\u8BE6\u60C5",
  interaction_target_lineup: "\u9635\u5BB9\u8BE6\u60C5",
  thread_load_failed: "\u8BC4\u8BBA\u52A0\u8F7D\u5931\u8D25",
  thread_not_found: "\u8BC4\u8BBA\u4E0D\u5B58\u5728",
  thread_not_found_hint: "\u8BE5\u8BC4\u8BBA\u53EF\u80FD\u5DF2\u88AB\u5220\u9664",
  thread_no_replies: "\u8FD8\u6CA1\u6709\u56DE\u590D\uFF0C\u6765\u62A2\u4E00\u697C",
  thread_reply_placeholder: "\u5199\u8BC4\u8BBA...",
  article_share_copied: "\u6587\u7AE0\u94FE\u63A5\u5DF2\u590D\u5236\uFF0C\u53BB\u5206\u4EAB\u7ED9\u670B\u53CB\u5427",
  article_share_title_attr: "\u590D\u5236\u94FE\u63A5\u5206\u4EAB",
  article_edit_title_attr: "\u7F16\u8F91\u6587\u7AE0",
  article_delete_title_attr: "\u5220\u9664\u6587\u7AE0",
  article_delete_confirm: "\u786E\u5B9A\u5220\u9664\u8FD9\u7BC7\u6587\u7AE0\u5417\uFF1F\u5220\u9664\u540E\u4E0D\u53EF\u6062\u590D\u3002",
  article_deleted_toast: "\u6587\u7AE0\u5DF2\u5220\u9664",
  self_combat_resonance_confirm: "\u786E\u8BA4\u4F7F\u7528\u5171\u9E23\u9B54\u6CD5\uFF1F\u672C\u56DE\u5408\u5C06\u81EA\u52A8\u6267\u884C",
  self_combat_resonance_title: "\u5171\u9E23\u9B54\u6CD5",
  bug_report_category_label: "\u573A\u666F\u5206\u7C7B",
  bug_report_category_skill_effect: "\u6280\u80FD\u6548\u679C\u5F02\u5E38",
  bug_report_category_damage_calculation: "\u4F24\u5BB3\u8BA1\u7B97\u9519\u8BEF",
  bug_report_category_status_effect: "\u72B6\u6001\u6548\u679C\u5F02\u5E38",
  bug_report_category_trait_trigger: "\u7279\u6027\u89E6\u53D1\u5F02\u5E38",
  bug_report_category_combo_transmission: "\u8FDE\u51FB/\u4F20\u52A8\u5F02\u5E38",
  bug_report_category_defense_response: "\u9632\u5FA1/\u5E94\u5BF9\u5F02\u5E38",
  bug_report_category_other: "\u5176\u4ED6",
  bug_report_submitted_title: "\u5DF2\u63D0\u4EA4",
  bug_report_copied_title: "\u5DF2\u590D\u5236\u5230\u526A\u8D34\u677F",
  bug_report_copied_server_fail: "\u670D\u52A1\u7AEF\u63D0\u4EA4\u5931\u8D25\uFF0C\u5185\u5BB9\u5DF2\u590D\u5236\uFF0C\u8BF7\u7C98\u8D34\u7ED9\u5F00\u53D1\u8005",
  bug_report_clipboard_unavailable: "\u63D0\u4EA4\u5931\u8D25\u4E14\u526A\u8D34\u677F\u4E0D\u53EF\u7528\uFF0C\u8BF7\u91CD\u8BD5",
  bug_report_copied_not_logged_in: "\u672A\u767B\u5F55\u65E0\u6CD5\u63D0\u4EA4\u670D\u52A1\u7AEF\uFF0C\u8BF7\u7C98\u8D34\u7ED9\u5F00\u53D1\u8005\uFF0C\u9644\u4E0A\u622A\u56FE\u5C06\u6709\u52A9\u4E8E\u5B9A\u4F4D",
  bug_report_copy_failed: "\u590D\u5236\u5931\u8D25\uFF08\u6D4F\u89C8\u5668\u53EF\u80FD\u672A\u6388\u6743\u526A\u8D34\u677F\uFF09\uFF0C\u8BF7\u91CD\u8BD5",
  bug_report_clip_header: "\u3010Bug \u4E0A\u62A5\u3011",
  bug_report_clip_category: "\u5206\u7C7B\uFF1A",
  bug_report_clip_desc: "\u63CF\u8FF0\uFF1A",
  bug_report_clip_snapshot: "--- \u5BF9\u5C40\u5FEB\u7167 ---",
  pet_sort_field_pokedex: "\u56FE\u9274\u5E8F\u53F7",
  pet_sort_field_name: "\u540D\u79F0",
  pet_sort_field_stat_total: "\u79CD\u65CF\u503C\u603B\u548C",
  pet_sort_field_hp: "\u751F\u547D",
  pet_sort_field_attack: "\u7269\u653B",
  pet_sort_field_magic_attack: "\u9B54\u653B",
  pet_sort_field_defense: "\u7269\u9632",
  pet_sort_field_magic_defense: "\u9B54\u9632",
  pet_sort_field_speed: "\u901F\u5EA6",
  pet_sort_field_effective_balance: "\u6709\u6548\xB7\u7EFC\u5408",
  pet_sort_field_effective_attack: "\u6709\u6548\xB7\u7269\u653B",
  pet_sort_field_effective_magic_attack: "\u6709\u6548\xB7\u9B54\u653B",
  pet_sort_field_effective_defense: "\u6709\u6548\xB7\u7269\u9632",
  pet_sort_field_effective_magic_defense: "\u6709\u6548\xB7\u9B54\u9632",
  pet_sort_field_star_value: "\u661F\u5149\u503C",
  pet_sort_field_review_price: "\u6D1B\u514B\u8D1D",
  pet_list_sort_asc: "\u5347\u5E8F",
  pet_list_sort_desc: "\u964D\u5E8F",
  pet_list_full_match: "\u5168\u547D\u4E2D",
  pet_list_partial_match: "\u547D\u4E2D {{matched}}/{{total}}",
  pet_list_group_no_match: "\u65E0\u5339\u914D\u7ED3\u679C",
  pet_list_full_match_keywords: "\u5168\u547D\u4E2D\uFF08{{count}} \u4E2A\u5173\u952E\u8BCD\uFF09",
  pet_list_full_match_keywords_one: "\u5168\u547D\u4E2D\uFF08{{count}} \u4E2A\u5173\u952E\u8BCD\uFF09",
  pet_list_full_match_keywords_other: "\u5168\u547D\u4E2D\uFF08{{count}} \u4E2A\u5173\u952E\u8BCD\uFF09",
  pet_list_partial_match_keywords: "\u547D\u4E2D {{matched}}/{{total}} \u4E2A\u5173\u952E\u8BCD",
  pet_list_form_count: "{{count}} \u5F62\u6001",
  pet_list_form_count_one: "{{count}} \u5F62\u6001",
  pet_list_form_count_other: "{{count}} \u5F62\u6001",
  pet_list_hit_prefix: "\uFF5C\u547D\u4E2D\uFF1A",
  pet_list_multi_keywords: "\u591A\u6761\u4EF6\uFF1A{{count}} \u4E2A\u5173\u952E\u8BCD",
  pet_list_multi_keywords_one: "\u591A\u6761\u4EF6\uFF1A{{count}} \u4E2A\u5173\u952E\u8BCD",
  pet_list_multi_keywords_other: "\u591A\u6761\u4EF6\uFF1A{{count}} \u4E2A\u5173\u952E\u8BCD",
  pet_list_family_count: "{{filtered}} / {{total}} \u5BB6\u65CF",
  pet_list_condition_filter: "\u6761\u4EF6\u7B5B\u9009",
  pet_list_clear_filter: "\u6E05\u9664\u7B5B\u9009",
  pet_list_load_failed_detail: "\u6570\u636E\u52A0\u8F7D\u5931\u8D25\uFF1A{{reason}}",
  pet_list_stat_star_value: "\u661F\u5149\u503C {{value}}",
  pet_list_stat_review_price: "\u6D1B\u514B\u8D1D {{value}}",
  legal_privacy_web_title_1: "\u4E00\u3001\u6211\u4EEC\u662F\u8C01",
  legal_privacy_web_title_2: "\u4E8C\u3001\u8D26\u53F7\u4E0E\u767B\u5F55\u4FE1\u606F\uFF08\u4E1A\u52A1\u5FC5\u9700\uFF09",
  legal_privacy_web_title_3: "\u4E09\u3001\u5BF9\u5C40\u6570\u636E\u7684\u4E0A\u4F20\uFF08\u7ECF\u60A8\u5355\u72EC\u540C\u610F\uFF09",
  legal_privacy_web_title_4: "\u56DB\u3001\u6570\u636E\u7684\u5B58\u50A8\u4E0E\u5171\u4EAB",
  legal_privacy_web_title_5: "\u4E94\u3001\u60A8\u7684\u6743\u5229",
  legal_privacy_web_title_6: "\u516D\u3001\u672A\u6210\u5E74\u4EBA\u4FDD\u62A4",
  legal_privacy_web_title_7: "\u4E03\u3001\u653F\u7B56\u7684\u53D8\u66F4",
  legal_privacy_web_body_1: '\u672C\u9690\u79C1\u653F\u7B56\u9002\u7528\u4E8E Loy Showdown \u7F51\u9875\u7248\uFF08\u4EE5\u4E0B\u7B80\u79F0\u4E3A"\u672C\u7F51"\uFF09\u3002\u8FD0\u8425\u4E3B\u4F53\uFF1A[\u8FD0\u8425\u4E3B\u4F53\u540D\u79F0]\uFF1B\u8054\u7CFB\u90AE\u7BB1\uFF1A[\u9690\u79C1\u8054\u7CFB\u90AE\u7BB1]',
  legal_privacy_web_body_2: "\u4E3A\u63D0\u4F9B\u7F51\u9875\u7248\u8D26\u53F7\u529F\u80FD\uFF0C\u6211\u4EEC\u6536\u96C6\u5E76\u5904\u7406\uFF1A\u7528\u6237\u540D\u3001\u5BC6\u7801\u3001\u90AE\u7BB1\uFF08\u6CE8\u518C/\u767B\u5F55\uFF0C\u52A0\u5BC6\u4F20\u8F93\u81F3\u81EA\u6709\u670D\u52A1\u5668\uFF09\uFF1B\u767B\u5F55\u540E token\uFF08\u7EF4\u6301\u4F1A\u8BDD\uFF0C\u5B58\u4E8E\u60A8\u7684\u6D4F\u89C8\u5668 localStorage\uFF0C\u9000\u51FA\u767B\u5F55\u5373\u6E05\u9664\uFF09\uFF1A",
  legal_privacy_web_body_3: "\u5728\u7EBF\u5BF9\u6218\u7ED3\u679C\uFF08\u80DC\u8D1F\u3001\u8BC4\u5206/\u56DE\u5408\u3001\u961F\u4F0D\u5FEB\u7167\uFF09\u4E3A\u63D0\u4F9B\u6392\u4F4D\u3001\u6392\u884C\u699C\u4E0E\u8BC4\u5206\u670D\u52A1\u7684\u6838\u5FC3\u4E1A\u52A1\u5FC5\u9700\uFF0C\u5C06\u4E0A\u4F20\u81F3\u670D\u52A1\u5668\n\u8131\u654F\u5BF9\u5C40\u7EDF\u8BA1\u4E0E\u9010\u56DE\u5408\u51B3\u7B56\u6570\u636E\u4EC5\u5728\u60A8\u540C\u610F\u672C\u653F\u7B56\u540E\u4E0A\u4F20\uFF08\u6CE8\u518C\u65F6\u5355\u72EC\u52FE\u9009\u5373\u89C6\u4E3A\u540C\u610F\uFF09\uFF0C\u7528\u9014\u4E3A\u5BF9\u6218\u7EDF\u8BA1\u5206\u6790\u4E0E AI \u5BF9\u6218\u6C34\u5E73\u8BAD\u7EC3\n\xB7 \u8131\u654F\u5BF9\u5C40\u7EDF\u8BA1\uFF1A\u7CBE\u7075\u4F7F\u7528\u4E0E\u80DC\u8D1F\uFF08\u4E0D\u542B\u53EF\u8BC6\u522B\u4E2A\u4EBA\u8EAB\u4EFD\u7684\u5B57\u6BB5\uFF09\n\xB7 \u9010\u56DE\u5408\u51B3\u7B56\u6570\u636E\uFF1A\u6BCF\u56DE\u5408\u7684\u9009\u62E9\u4E0E\u5BF9\u5C40\u4E8B\u4EF6\uFF0C\u53E6\u6709 312 \u7EF4\u6218\u6597\u72B6\u6001\u7279\u5F81\n\xB7 \u672C\u5730\u5BF9\u5C40\uFF08\u5DE6\u53F3\u4E92\u640F\u672C\u5730 AI\uFF09\u7531\u672C\u7AEF\u5B9E\u65F6\u7F16\u7801\uFF0C\u5728\u7EBF\u5BF9\u5C40\u7531\u670D\u52A1\u5668\u5728\u6BCF\u56DE\u5408\u7ED3\u7B97\u65F6\u7F16\u7801\u5E76\u968F\u56DE\u5408\u7ED3\u679C\u4E0B\u53D1\u81F3\u672C\u7AEF\n\xB7 \u79BB\u7EBF\u6838\u5FC3\u5B50\u96C6\uFF1A\u79CD\u5B50\u6570\u636E\uFF08\u7CBE\u7075/\u6280\u80FD/\u514B\u5236/\u672F\u8BED/\u8BC4\u4EF7\uFF09\u968F\u5E94\u7528\u6253\u5305\uFF0C\u65E0\u9700\u8054\u7F51\n\xB7 \u5747\u4EE5\u8131\u654F\u5F62\u5F0F\uFF08base64 \u6570\u503C\u5411\u91CF\uFF0C\u4E0D\u542B\u7CBE\u7075/\u6280\u80FD\u540D\u79F0\u7B49\u6587\u672C\uFF09\u53C2\u4E0E\u4E0A\u4F20\n\u60A8\u53EF\u968F\u65F6\u5728\u672C\u9875\u64A4\u56DE\u540C\u610F\uFF0C\u64A4\u56DE\u540E\u7ACB\u5373\u505C\u6B62\u4E0A\u4F20",
  legal_privacy_web_body_4: "\u8D26\u53F7\u6570\u636E\u5B58\u4E8E\u6211\u4EEC\u81EA\u6709\u670D\u52A1\u5668\u3002\u6211\u4EEC\u4E0D\u4F1A\u5411\u5E7F\u544A\u5546\u51FA\u552E\u60A8\u7684\u4E2A\u4EBA\u4FE1\u606F\uFF0C\u4EA6\u65E0\u7B2C\u4E09\u65B9\u5206\u6790\u8FFD\u8E2A\uFF1B\u9664\u6CD5\u5F8B\u6CD5\u89C4\u8981\u6C42\u6216\u60A8\u540C\u610F\u5916\uFF0C\u4E0D\u5171\u4EAB\u60A8\u7684\u4E2A\u4EBA\u4FE1\u606F",
  legal_privacy_web_body_5: '\u60A8\u4EAB\u6709\u67E5\u9605\u3001\u66F4\u6B63\u3001\u5220\u9664\u3001\u6CE8\u9500\u8D26\u53F7\u7B49\u6743\u5229\uFF0C\u53EF\u901A\u8FC7\u8BBE\u7F6E\u9875\u6216\u8054\u7CFB\u90AE\u7BB1\u884C\u4F7F\u3002\u6D4F\u89C8\u5668 localStorage \u4E2D\u7684 token \u53EF\u968F\u65F6\u901A\u8FC7"\u9000\u51FA\u767B\u5F55"\u6E05\u9664',
  legal_privacy_web_body_6: "\u6211\u4EEC\u4E0D\u4F1A\u6545\u610F\u6536\u96C6\u672A\u6210\u5E74\u4EBA\u7684\u4E2A\u4EBA\u4FE1\u606F\uFF1B\u5982\u53D1\u73B0\u8BEF\u6536\u96C6\uFF0C\u5C06\u53CA\u65F6\u5220\u9664\u3002\u672A\u6EE1 18 \u5468\u5C81\u8BF7\u5728\u76D1\u62A4\u4EBA\u966A\u540C\u4E0B\u4F7F\u7528",
  legal_privacy_web_body_7: "\u6211\u4EEC\u53EF\u80FD\u9002\u65F6\u4FEE\u8BA2\u672C\u653F\u7B56\uFF0C\u91CD\u5927\u53D8\u66F4\u5C06\u901A\u8FC7\u7F51\u7AD9\u516C\u544A\u901A\u77E5\u3002\u672C\u653F\u7B56\u9876\u90E8\u6807\u6CE8\u751F\u6548\u65E5\u671F",
  legal_privacy_web_consent_title: "\u5BF9\u5C40\u6570\u636E\u4E0A\u4F20\u540C\u610F",
  legal_privacy_web_status_syncing: "\u6B63\u5728\u540C\u6B65\u540C\u610F\u72B6\u6001",
  legal_privacy_web_status_consented: "\u5F53\u524D\u72B6\u6001\uFF1A\u5DF2\u540C\u610F\uFF08\u4E0A\u4F20\u8131\u654F\u7EDF\u8BA1\u4E0E\u9010\u56DE\u5408\u6570\u636E\uFF09",
  legal_privacy_web_status_not_consented: "\u5F53\u524D\u72B6\u6001\uFF1A\u672A\u540C\u610F\uFF08\u5BF9\u5C40\u6570\u636E\u4E0D\u4F1A\u4E0A\u4F20\uFF09",
  legal_privacy_web_processing: "\u5904\u7406\u4E2D\u2026",
  evaluation_load_failed: "\u8BC4\u4EF7\u6570\u636E\u52A0\u8F7D\u5931\u8D25",
  evaluation_rule_title: "\u7EFC\u5408\u8BC4\u4EF7\u89C4\u5219\u8BF4\u660E",
  evaluation_rule_body: '\u3010\u6570\u636E\u6765\u6E90\u3011\n\u8BC4\u4EF7\u7ED3\u679C\u7531\u5F00\u53D1\u673A\u79BB\u7EBF\u6279\u5904\u7406\u8BA1\u7B97\u751F\u6210\uFF0C\u5927\u7248\u672C\u66F4\u65B0\u65F6\u91CD\u7B97\uFF0C\u5BA2\u6237\u7AEF\u53EA\u8BFB\u5C55\u793A\uFF0C\u4E0D\u5360\u7528\u8FD0\u884C\u65F6\u8D44\u6E90\u3002\n\n\u3010\u8BA1\u7B97\u65B9\u5F0F\uFF08v2 \u771F\u5B9E\u5BF9\u6218\uFF09\u3011\n\u6BCF\u53EA\u7CBE\u7075\u5728\u6807\u51C6\u73AF\u5883\u4E0B\u4E0E"\u57FA\u51C6\u7CBE\u7075"\u8FDB\u884C\u771F\u5B9E\u5BF9\u6218\uFF1A\u53CC\u65B9\u884C\u52A8\u7531 AI \u519B\u5E08\uFF08MCTS\uFF09\u51B3\u7B56\uFF0C\u5B8C\u6574\u6A21\u62DF\u771F\u5B9E\u5BF9\u6218\u7684\u56DE\u5408\u6D41\u7A0B\u3002\n\xB7 \u8F93\u51FA\u7EF4\u5EA6\uFF1A\u643A\u5E26\u7269\u653B/\u9B54\u653B\u6280\u80FD\u5BF9\u6218\u57FA\u51C6\u7CBE\u7075\uFF0C\u5206\u6570 = \u6BCF\u56DE\u5408\u5E73\u5747\u8F93\u51FA\n\xB7 \u8010\u4E45\u7EF4\u5EA6\uFF1A\u4E0D\u653B\u51FB\u627F\u53D7\u57FA\u51C6\u7CBE\u7075\u5355\u7CFB\u8F93\u51FA\uFF0C\u5206\u6570 = \u9635\u4EA1\u524D\u5B58\u6D3B\u56DE\u5408\u6570\n\xB7 \u961F\u53CB\u7EF4\u5EA6\uFF1A\u4E3B\u653B\u624B + \u5019\u9009\u961F\u53CB 2v1 \u5BF9\u6218\u57FA\u51C6\u7CBE\u7075\n\n\u3010\u4E94\u4E2A\u7EF4\u5EA6\u3011\n\xB7 \u7269\u653B\u8F93\u51FA / \u9B54\u653B\u8F93\u51FA\uFF1A\u767E\u5206\u5236\u5206\uFF08\u5168\u5F62\u6001\u5F52\u4E00\u5316\uFF09\n\xB7 \u7269\u9632\u8010\u4E45 / \u9B54\u9632\u8010\u4E45\uFF1A\u767E\u5206\u5236\u5206\uFF08\u627F\u53D7\u5BF9\u5E94\u653B\u51FB\u5B58\u6D3B\u56DE\u5408\uFF09\n\xB7 \u901F\u5EA6\uFF1A\u767E\u5206\u5236\u5206\uFF08\u6EE1\u7EA7\u6EE1\u4E2A\u4F53\u6700\u4F18\u6027\u683C\u4E0B\u7684\u901F\u5EA6\u80FD\u529B\u503C\u5F52\u4E00\u5316\uFF09\n\n\u3010\u4E3A\u4EC0\u4E48\u6709\u7684\u7CBE\u7075\u4F1A\u51FA\u73B0\u591A\u6B21\uFF1F\u3011\n\u8BC4\u4EF7\u6309"\u5F62\u6001"\u7C92\u5EA6\u8BA1\u7B97\uFF0C\u591A\u5F62\u6001\u7CBE\u7075\u7684\u4E0D\u540C\u6700\u9AD8\u9636\u5F62\u6001\u72EC\u7ACB\u8BC4\u4EF7\uFF0C\u56E0\u6B64\u4F1A\u4EE5\u4E0D\u540C\u5F62\u6001\u5404\u4E0A\u699C\u4E00\u6B21\u3002',
  evaluation_empty: "\u8BC4\u4EF7\u6570\u636E\u5C1A\u672A\u751F\u6210",
  evaluation_empty_hint: "\u7CBE\u7075\u7EFC\u5408\u8BC4\u4EF7\u6570\u636E\u5728\u5927\u7248\u672C\u66F4\u65B0\u65F6\u7531\u5F00\u53D1\u673A\u79BB\u7EBF\u8BA1\u7B97\u751F\u6210\u3002",
  md_tab_pet: "\u7CBE\u7075",
  md_tab_skill: "\u6280\u80FD",
  md_tab_type: "\u5C5E\u6027",
  md_tab_bloodline: "\u8840\u8109",
  md_tab_magic: "\u9B54\u6CD5",
  md_tab_trait: "\u7279\u6027",
  md_back_to_pets: "\u2190 \u8FD4\u56DE\u7CBE\u7075\u5217\u8868",
  md_search_pets: "\u641C\u7D22\u7CBE\u7075",
  md_search_skills: "\u641C\u7D22\u6280\u80FD",
  md_form_count: "{{count}} \u5F62\u6001",
  md_form_count_one: "{{count}} \u5F62\u6001",
  md_form_count_other: "{{count}} \u5F62\u6001",
  md_bloodline_leader: "\u9996\u9886\u8840\u8109",
  md_bloodline_type: "{{label}}\u7CFB\u8840\u8109",
  md_no_magic_data: "\u6682\u65E0\u5171\u9E23\u9B54\u6CD5\u6570\u636E",
  md_no_trait_data: "\u6682\u65E0\u7279\u6027\u6570\u636E",
  md_form_leader_named: "{{name}}\uFF08{{form}}\xB7\u9996\u9886\uFF09",
  md_form_leader: "{{name}}\uFF08\u9996\u9886\uFF09",
  md_form_named: "{{name}}\uFF08{{form}}\uFF09",
  md_edit: "\u7F16\u8F91",
  md_preview: "\u9884\u89C8",
  md_tip_heading: "# \u6807\u9898",
  md_tip_bold: "**\u52A0\u7C97**",
  md_tip_italic: "*\u659C\u4F53*",
  md_tip_code: "`\u4EE3\u7801`",
  md_tip_strike: "~~\u5220\u9664\u7EBF~~",
  md_tip_list: "- \u65E0\u5E8F\u5217\u8868",
  md_tip_quote: "> \u5F15\u7528",
  md_tip_link: "[\u6587\u5B57](\u7F51\u5740) \u63D2\u5165\u94FE\u63A5",
  md_tip_resource: "\u63D2\u5165\u8D44\u6E90\u5F15\u7528\uFF08\u7CBE\u7075/\u6280\u80FD/\u5C5E\u6027/\u8840\u8109/\u9B54\u6CD5/\u7279\u6027\uFF09",
  md_sample_bold: "\u52A0\u7C97",
  md_sample_italic: "\u659C\u4F53",
  md_sample_code: "\u4EE3\u7801",
  md_sample_strike: "\u5220\u9664\u7EBF",
  md_link: "\u94FE\u63A5",
  md_resource: "\u8D44\u6E90",
  md_insert_link_title: "\u63D2\u5165\u94FE\u63A5",
  md_link_text_placeholder: "\u663E\u793A\u6587\u5B57\uFF08\u7559\u7A7A\u7528\u9009\u4E2D\u6587\u672C\uFF09",
  md_link_url_placeholder: "\u94FE\u63A5\u5730\u5740\uFF08https://\u2026\uFF09",
  md_insert: "\u63D2\u5165",
  md_link_default_text: "\u94FE\u63A5\u6587\u5B57",
  md_preview_empty: "\uFF08\u7A7A\uFF09",
  md_candidates_prefix: "\u53EF\u5F15\u7528\uFF1A",
  md_candidate_set_ref: "\u8BBE\u4E3A{{kind}}\u5F15\u7528",
  ai_advice_title: "AI \u519B\u5E08\u5EFA\u8BAE",
  ai_advice_summary: "\u5C40\u9762\u603B\u7ED3 \xB7 R{{turn}}",
  ai_advice_recommendation: "\u6211\u65B9\u5EFA\u8BAE",
  ai_advice_action_winrate: "\u64CD\u4F5C\u80DC\u7387\uFF08MCTS\uFF09",
  ai_advice_gto: "GTO {{value}}%",
  ai_advice_alternatives: "\u5907\u9009\u65B9\u6848",
  ai_advice_risks: "\u98CE\u9669\u63D0\u793A",
  ai_advice_enemy_prediction: "\u654C\u65B9\u9884\u6D4B",
  ai_advice_confidence_value: "\u7F6E\u4FE1 {{value}}%",
  ai_advice_no_prediction: "\u6570\u636E\u4E0D\u8DB3\uFF0C\u6682\u65E0\u9884\u6D4B",
  ai_advice_threat_high: "\u9AD8",
  ai_advice_threat_medium: "\u4E2D",
  ai_advice_threat_low: "\u4F4E",
  ai_advice_tendency: "\u535A\u5F08\u503E\u5411",
  ai_advice_confidence_label: "\u7F6E\u4FE1{{label}}",
  ai_advice_no_tendency: "\u5C1A\u672A\u89C2\u6D4B\u5230\u654C\u65B9\u52A8\u4F5C\uFF0C\u6682\u65E0\u98CE\u683C\u5224\u65AD",
  msg_scope_all: "\u6240\u6709\u4EBA",
  msg_scope_following: "\u5173\u6CE8\u7684\u4EBA",
  msg_scope_none: "\u4E0D\u63A5\u6536",
  msg_follower_receive: "\u63A5\u6536",
  msg_follower_never: "\u6C38\u4E0D\u63D0\u9192",
  msg_audience_all: "\u6240\u6709\u4EBA",
  msg_audience_following: "\u5173\u6CE8\u7684\u4EBA",
  msg_audience_mutual: "\u4E92\u76F8\u5173\u6CE8\u7684\u4EBA",
  msg_audience_none: "\u4E0D\u63A5\u6536",
  feedback_type_data_error: "\u6570\u636E\u9519\u8BEF",
  feedback_type_ui_issue: "\u754C\u9762\u95EE\u9898",
  feedback_type_feature_request: "\u529F\u80FD\u5EFA\u8BAE",
  feedback_type_other: "\u5176\u4ED6",
  feedback_status_pending: "\u5F85\u5904\u7406",
  feedback_status_in_progress: "\u8FDB\u884C\u4E2D",
  feedback_status_pending_verification: "\u5F85\u9A8C\u8BC1",
  feedback_status_closed: "\u5DF2\u5173\u95ED",
  lineup_code_invalid_format: "\u65E0\u6548\u7684\u9635\u5BB9\u7801\u683C\u5F0F",
  lineup_code_pet_not_found: "\u672A\u627E\u5230 baseConfId={{id}} \u7684\u7CBE\u7075\uFF0C\u5DF2\u8DF3\u8FC7",
  lineup_code_skill_counter: "{{name}} \u7684\u6280\u80FD ID {{id}} \u662F\u5E94\u5BF9\u6280\u80FD\uFF08{{counter}}\uFF09\uFF0C\u5DF2\u5FFD\u7565",
  lineup_code_skill_not_found: "\u6280\u80FD game_skill_id={{id}} \u672A\u5728\u672C\u5730\u56FE\u9274\u627E\u5230\uFF0C\u5DF2\u5FFD\u7565",
  lineup_code_pet_no_base_conf_id: "\u7CBE\u7075\u300C{{name}}\u300D\u65E0 game_base_conf_id\uFF0C\u69FD\u4F4D\u672A\u7F16\u7801",
  lineup_code_usage_hint: "\u4F7F\u7528\u65B9\u6CD5\uFF1A\u590D\u5236\u5168\u90E8\u5185\u5BB9\uFF0C\u7C98\u8D34\u5230\u6E38\u620F\u7F16\u961F\u754C\u9762\u5BFC\u5165\u3002",
  conversation_time_hours_ago_format: "{{hours}}\u5C0F\u65F6\u524D",
  conversation_time_days_ago_format: "{{days}}\u5929\u524D",
  pet_build_sync_empty_local: "\u672C\u5730\u6CA1\u6709\u7CBE\u7075\u914D\u7F6E\u53EF\u4E0A\u4F20",
  pet_build_sync_uploaded_format: "\u5DF2\u4E0A\u4F20 {{count}} \u4E2A\u7CBE\u7075\u914D\u7F6E\u5230\u4E91\u7AEF",
  pet_build_sync_uploaded_format_one: "\u5DF2\u4E0A\u4F20 {{count}} \u4E2A\u7CBE\u7075\u914D\u7F6E\u5230\u4E91\u7AEF",
  pet_build_sync_uploaded_format_other: "\u5DF2\u4E0A\u4F20 {{count}} \u4E2A\u7CBE\u7075\u914D\u7F6E\u5230\u4E91\u7AEF",
  pet_build_sync_nothing: "\u6682\u65E0\u53EF\u540C\u6B65\u7684\u7CBE\u7075\u914D\u7F6E\uFF08\u8BF7\u5148\u65B0\u5EFA\u5E76\u4FDD\u5B58\u914D\u7F6E\uFF09",
  pet_build_sync_incremental_done: "\u589E\u91CF\u540C\u6B65\u5B8C\u6210\uFF1A\u4E0A\u4F20 {{upserted}} \u4E2A\u914D\u7F6E{{deletedPart}}",
  pet_build_sync_deleted_part: "\uFF0C\u5220\u9664 {{count}} \u4E2A",
  pet_build_sync_deleted_part_one: "\uFF0C\u5220\u9664 {{count}} \u4E2A",
  pet_build_sync_deleted_part_other: "\uFF0C\u5220\u9664 {{count}} \u4E2A",
  support_thanks_mock: "\u611F\u8C22\u60A8\u7684\u652F\u6301\uFF01\uFF08\u652F\u4ED8\u529F\u80FD\u5F00\u53D1\u4E2D\uFF09",
  support_amount_yuan: "{{amount}}\u5143",
  proposal_tab_all: "\u5168\u90E8\u63D0\u6848",
  ai_advice_switch_pet: "\u5EFA\u8BAE\u6362\u4EBA\uFF1A{{name}}",
  ai_advice_switch_pet_missing: "\u5EFA\u8BAE\u6362\u4EBA\uFF08\u76EE\u6807\u7CBE\u7075\u6570\u636E\u7F3A\u5931\uFF09",
  ai_advice_resonance_only: "\u5EFA\u8BAE\u91CA\u653E\u5171\u9E23\u9B54\u6CD5\uFF08\u672C\u56DE\u5408\u4E0D\u6267\u884C\u5176\u4ED6\u64CD\u4F5C\uFF09",
  ai_advice_use_skill: "\u5EFA\u8BAE\u4F7F\u7528\u6280\u80FD\uFF1A{{name}}",
  ai_advice_use_skill_missing: "\u5EFA\u8BAE\u4F7F\u7528\u6280\u80FD\uFF08\u6570\u636E\u7F3A\u5931\uFF09",
  ai_advice_engine_default: "\u5F15\u64CE\u5EFA\u8BAE\uFF1A\u6267\u884C\u8BE5\u56DE\u5408\u64CD\u4F5C",
  ai_advice_no_operable_pet: "\u65E0\u53EF\u64CD\u4F5C\u7CBE\u7075",
  ai_advice_fallback_switch_low_hp: "\u5EFA\u8BAE\u6362\u4EBA\uFF1A{{name}}\uFF08\u5F53\u524D\u8840\u91CF\u4F4E\uFF0C\u6362\u66F4\u5065\u5EB7\u7684\u7CBE\u7075\uFF09",
  ai_advice_fallback_skill_top: "\u5EFA\u8BAE\u4F7F\u7528\u6280\u80FD\uFF1A{{name}}\uFF08\u5F53\u524D\u5A01\u529B\u6700\u9AD8\uFF09",
  ai_advice_fallback_skill_charge: "\u5EFA\u8BAE\u5148\u4F7F\u7528{{name}}\u79EF\u84C4\u80FD\u91CF",
  ai_advice_fallback_default: "\u5EFA\u8BAE\u6267\u884C\u6280\u80FD\u64CD\u4F5C",
  speed_line_nature_up: "\u6027\u683C+",
  speed_line_nature_neutral: "\u4E2D\u6027",
  speed_line_nature_down: "\u6027\u683C-",
  speed_line_need_my_lineup: "\u8BF7\u5148\u8865\u5168\u6211\u65B9\u9635\u5BB9\u540E\u518D\u5206\u6790",
  speed_line_need_enemy_lineup: "\u8BF7\u5148\u8865\u5168\u654C\u65B9\u9635\u5BB9\u540E\u518D\u5206\u6790",
  speed_line_lead_us: "\u5EFA\u8BAE\u7531 {{myName}} \u9996\u53D1\uFF08\u901F\u5EA6 {{mySpeed}} > \u654C\u65B9\u6700\u9AD8 {{enemyMax}}\uFF0C\u53EF\u786E\u4FDD\u5148\u624B\uFF09\u3002",
  speed_line_lead_enemy: "\u654C\u65B9 {{enemyName}} \u53EF\u80FD\u5148\u624B\uFF08\u6700\u4F4E {{enemyMin}} > \u6211\u65B9 {{mySpeed}}\uFF09\uFF0C\u5EFA\u8BAE\u907F\u5F00\u9996\u56DE\u5408\u786C\u62FC\u6216\u6362\u9AD8\u6297\u6027\u9996\u53D1\u3002",
  speed_line_lead_close: "\u901F\u5EA6\u63A5\u8FD1\uFF1A\u6211\u65B9 {{myName}} \u901F\u5EA6 {{mySpeed}} \u4E0E\u654C\u65B9 {{enemyName}}\uFF08{{range}}\uFF09\u5B58\u5728\u4E0D\u786E\u5B9A\u6027\uFF0C\u9700\u7ED3\u5408\u6027\u683C/\u4E2A\u4F53\u63A8\u65AD\u3002",
  local_ai_battle_no_weather: "\u65E0\u5929\u6C14",
  local_ai_battle_weather_turns_left: "\uFF08\u5269 {{turns}} \u56DE\u5408\uFF09",
  local_ai_battle_reason_mcts_stats: "\u57FA\u4E8E\u5F53\u524D\u4F1A\u8BDD\u72B6\u6001\u7684 MCTS \u7EDF\u8BA1\uFF08\u80DC\u7387=\u5E73\u5747\u56DE\u62A5\u8FD1\u4F3C\uFF0CGTO \u9891\u7387=\u8BBF\u95EE\u5360\u6BD4\uFF09\u3002",
  local_ai_battle_reason_mcts_search: "\u57FA\u4E8E\u5F53\u524D\u4F1A\u8BDD\u72B6\u6001\u7684 MCTS \u641C\u7D22\uFF08\u4FDD\u7559\u8FD0\u884C\u65F6\u80FD\u91CF/HP \u5168\u91CF\uFF09\u3002",
  local_ai_battle_reason_fallback: "\u5F15\u64CE\u641C\u7D22\u6682\u4E0D\u53EF\u7528\uFF0C\u5DF2\u964D\u7EA7\u672C\u5730\u542F\u53D1\u5F0F\u3002",
  local_ai_battle_alt_skill: "\u6280\u80FD {{name}}\uFF08\u8017 {{cost}}\uFF09",
  local_ai_battle_alt_switch: "\u6362\u4EBA {{name}}",
  local_ai_battle_risk_my_low_hp: "\u6211\u65B9\u5F53\u524D\u7CBE\u7075\u8840\u91CF\u4F4E\u4E8E 30%\uFF0C\u7559\u610F\u6362\u4EBA\u7A97\u53E3",
  local_ai_battle_risk_enemy_low_hp: "\u5BF9\u624B\u5F53\u524D\u7CBE\u7075\u8840\u91CF\u504F\u4F4E\uFF0C\u53EF\u4F18\u5148\u96C6\u706B",
  local_ai_battle_advice_summary: "\u7B2C {{round}} \u81EA\u7136\u56DE\u5408\uFF1A\u6211\u65B9\u5B58\u6D3B {{myAlive}}/{{myTotal}}\uFF0C\u5BF9\u624B {{enemyAlive}}/{{enemyTotal}}\uFF1B\u5F53\u524D {{myPet}} vs {{enemyPet}}",
  local_ai_battle_pet_state: "{{name}}\uFF08HP {{hp}}/{{maxHp}}\uFF0C\u80FD\u91CF {{energy}}/{{energyCap}}\uFF09",
  local_ai_battle_pet_state_enemy: "{{name}}\uFF08HP {{hp}}/{{maxHp}}\uFF09",
  local_ai_battle_no_active_pet: "\u65E0\u51FA\u6218",
  local_ai_battle_none: "\u65E0",
  local_ai_battle_grade_label: "AI \u96BE\u5EA6",
  local_ai_battle_grade_free: "\u5165\u95E8",
  local_ai_battle_grade_standard: "\u6807\u51C6",
  local_ai_battle_grade_elite: "\u7CBE\u82F1",
  local_ai_battle_grade_switch_hint: "\u5207\u6362\u96BE\u5EA6\u5C06\u91CD\u65B0\u5F00\u5C40",
  local_ai_battle_round_status: "\u81EA\u7136\u56DE\u5408 {{round}}",
  local_ai_battle_lives_status: "\u5B58\u6D3B \u6211\u65B9 {{myAlive}}/{{myTotal}} \xB7 \u5BF9\u624B {{enemyAlive}}/{{enemyTotal}}",
  local_ai_battle_current_fainted: "\u5F53\u524D\u7CBE\u7075\u5DF2\u9635\u4EA1",
  local_ai_battle_skill_stats: "\u5A01 {{power}} \xB7 {{category}} \xB7 \u8017 {{cost}}",
  self_battle_pet_details: "\u7CBE\u7075\u8BE6\u60C5",
  self_battle_fainted_suffix: "\uFF08\u9635\u4EA1\uFF09",
  self_battle_export_lineup_section: "\u2550\u2550\u52A0\u5165\u9635\u5BB9\u914D\u7F6E\u2550\u2550",
  self_battle_export_me: "\u6211: {{code}}",
  self_battle_export_state_section: "\u2550\u2550\u5F00\u59CB\u5BF9\u5C40\u72B6\u6001\u2550\u2550",
  self_battle_export_phase: "\u9636\u6BB5: {{phase}}",
  self_battle_export_turn: "\u56DE\u5408: {{turn}}",
  self_battle_export_home_side: "\u4E3B\u573A\u65B9 {{side}}",
  self_battle_home_unset: "\u672A\u8BBE\u5B9A",
  self_battle_export_weather: "\u5929\u6C14: {{weather}}{{turns}}",
  self_battle_export_lives: "{{team1}}\u547D\u683C: {{lives1}} | {{team2}}\u547D\u683C: {{lives2}}",
  self_battle_export_winner: "\u80DC\u8005: {{side}}",
  self_battle_export_selected_log: "\u2550\u2550\u2550\u2550\u2550 \u9009\u4E2D\u56DE\u5408\u65E5\u5FD7 \u2550\u2550\u2550\u2550\u2550",
  self_battle_export_all_log: "\u2550\u2550\u2550\u2550\u2550 \u5168\u90E8\u56DE\u5408\u7ED3\u7B97 \u2550\u2550\u2550\u2550\u2550",
  battle_assistant_title: "\u6218\u6597\u52A9\u624B",
  assistant_lead_mine: "\u3010\u6211\u65B9\u9996\u53D1\u63A8\u8350\u3011{{name}}\uFF1A{{pct}}",
  assistant_lead_alts: "  \u5907\u9009\uFF1A{{alts}}",
  assistant_lead_enemy: "\u3010\u9884\u6D4B\u654C\u65B9\u9996\u53D1\u3011{{name}}\uFF1A{{pct}}",
  assistant_lead_scoring: "\u8BC4\u5206\u57FA\u4E8E\u591A\u7EF4\u4F24\u5BB3\u77E9\u9635\uFF1A\u8FDB\u653B\xD7\u9632\u5B88\xD7\u8986\u76D6\u7387\xD7\u901F\u5EA6",
  assistant_speed_summary: "\u6211\u65B9\u6700\u5FEB:  {{speed}}",
  battle_assistant_team_count: "{{name}}\uFF08{{count}}/6 \u53EA\uFF09",
  battle_assistant_team_count_one: "{{name}}\uFF08{{count}}/6 \u53EA\uFF09",
  battle_assistant_team_count_other: "{{name}}\uFF08{{count}}/6 \u53EA\uFF09",
  battle_assistant_magic_prefix: "\u5171\u9E23\u9B54\u6CD5\xB7{{name}}",
  battle_assistant_magic_configured: "\u5DF2\u914D\u7F6E",
  battle_assistant_no_magic: "\u65E0\u5171\u9E23\u9B54\u6CD5",
  battle_assistant_nature_fallback: "\u4E2D\u6BD2",
  battle_assistant_select_team_hint: "\u8BF7\u5148\u4ECE\u961F\u4F0D\u5E93\u4E2D\u9009\u62E9\u4E00\u65B9\uFF086 \u69FD\u4F4D\uFF09\u9635\u5BB9\uFF1B\u82E5\u65E0\u961F\u4F0D\uFF0C\u53EF\u5148\u5728\u5C0F\u961F\u9875\u521B\u5EFA\u3002",
  battle_assistant_slot_reselect_hint: "\u70B9\u51FB\u91CD\u65B0\u9009\u62E9 \xB7 \u957F\u6309\u6E05\u9664",
  battle_assistant_remove_slot: "\u79FB\u9664\u8BE5\u69FD\u4F4D",
  battle_assistant_slot_pick: "\u9009",
  battle_assistant_speed_range: "\u901F\u5EA6 {{range}}",
  battle_assistant_iv_range: "\u901F\u5EA6\u4E2A\u4F53: {{range}}",
  battle_assistant_team_attendance: "\u51FA\u52E4 {{count}}/6 \u53EA",
  battle_assistant_team_attendance_one: "\u51FA\u52E4 {{count}}/6 \u53EA",
  battle_assistant_team_attendance_other: "\u51FA\u52E4 {{count}}/6 \u53EA",
  battle_assistant_team_not_full: "\uFF08\u9635\u5BB9\u4E0D\u8DB3 6 \u53EA\uFF0C\u4E0D\u53EF\u9009\u62E9\uFF09",
  battle_assistant_legend_mine: "\u6211\u65B9\uFF08\u786E\u5B9A\u503C\uFF09",
  battle_assistant_legend_enemy: "\u654C\u65B9\uFF08\u901F\u5EA6\u8303\u56F4\uFF09",
  pet_build_list_title: "\u7CBE\u7075\u914D\u7F6E",
  pet_build_list_bloodline_leader: "\u9996\u9886\u8840\u8109",
  pet_build_list_bloodline_type: "{{type}}\u7CFB\u8840\u8109",
  pet_build_list_restore_done: "\u5DF2\u4ECE\u4E91\u7AEF\u6062\u590D {{count}} \u4E2A\u914D\u7F6E",
  pet_build_list_restore_done_one: "\u5DF2\u4ECE\u4E91\u7AEF\u6062\u590D {{count}} \u4E2A\u914D\u7F6E",
  pet_build_list_restore_done_other: "\u5DF2\u4ECE\u4E91\u7AEF\u6062\u590D {{count}} \u4E2A\u914D\u7F6E",
  pet_build_list_restore_skipped_part: "\uFF0C{{count}} \u4E2A\u56E0\u7CBE\u7075\u6570\u636E\u65E0\u6CD5\u5339\u914D\u8DF3\u8FC7",
  pet_build_list_restore_skipped_part_one: "\uFF0C{{count}} \u4E2A\u56E0\u7CBE\u7075\u6570\u636E\u65E0\u6CD5\u5339\u914D\u8DF3\u8FC7",
  pet_build_list_restore_skipped_part_other: "\uFF0C{{count}} \u4E2A\u56E0\u7CBE\u7075\u6570\u636E\u65E0\u6CD5\u5339\u914D\u8DF3\u8FC7",
  pet_build_list_sync_failed: "\u4E91\u540C\u6B65\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\uFF08\u9700\u767B\u5F55\u4E14\u670D\u52A1\u7AEF\u53EF\u8FBE\uFF09",
  pet_build_list_last_sync: "\u4E0A\u6B21\u540C\u6B65 {{time}}",
  pet_build_list_never_synced: "\u4ECE\u672A\u540C\u6B65",
  pet_build_list_sync_full: "\u5168\u91CF\u4E0A\u4F20",
  pet_build_list_sync_incremental: "\u589E\u91CF\u4E0A\u4F20",
  pet_build_list_sync_restore: "\u4ECE\u4E91\u7AEF\u6062\u590D",
  pet_build_list_create: "+ \u65B0\u5EFA\u914D\u7F6E",
  pet_build_list_all_types: "\u5168\u90E8\u5C5E\u6027",
  pet_build_list_empty: "\u6682\u65E0\u914D\u7F6E\uFF0C\u70B9\u51FB\u300C\u65B0\u5EFA\u914D\u7F6E\u300D\u5F00\u59CB\u3002",
  pet_build_list_empty_filtered: "\u6CA1\u6709\u5339\u914D\u7684\u914D\u7F6E",
  pet_build_list_shared_badge: "\u5DF2\u5206\u4EAB",
  pet_build_list_nature_none: "\u672A\u9009\u6027\u683C",
  pet_build_list_skill_count: "{{count}}/4 \u6280\u80FD",
  pet_build_list_skill_count_one: "{{count}}/4 \u6280\u80FD",
  pet_build_list_skill_count_other: "{{count}}/4 \u6280\u80FD",
  pet_build_list_view: "\u8BE6\u60C5",
  msg_default_peer_nickname: "\u73A9\u5BB6",
  conversation_time_weekday_0: "\u5468\u65E5",
  conversation_time_weekday_1: "\u5468\u4E00",
  conversation_time_weekday_2: "\u5468\u4E8C",
  conversation_time_weekday_3: "\u5468\u4E09",
  conversation_time_weekday_4: "\u5468\u56DB",
  conversation_time_weekday_5: "\u5468\u4E94",
  conversation_time_weekday_6: "\u5468\u516D",
  not_found_title: "\u9875\u9762\u8D70\u4E22\u4E86",
  not_found_subtitle: "\u60A8\u8BBF\u95EE\u7684\u9875\u9762\u4E0D\u5B58\u5728\u6216\u5DF2\u88AB\u79FB\u9664",
  not_found_back_home: "\u8FD4\u56DE\u9996\u9875",
  win_home_entry_pets_label: "\u7CBE\u7075\u56FE\u9274",
  win_home_entry_pets_desc: "\u6D4F\u89C8\u5168\u90E8\u7CBE\u7075\u4E0E\u5F62\u6001",
  win_home_entry_skills_label: "\u6280\u80FD\u67E5\u8BE2",
  win_home_entry_skills_desc: "\u6280\u80FD\u5C5E\u6027/\u5206\u7C7B/\u5B66\u4E60\u9014\u5F84",
  win_home_entry_party_label: "\u961F\u4F0D\u914D\u7F6E",
  win_home_entry_party_desc: "6 \u69FD\u4F4D\u914D\u961F\u4E0E\u5F31\u70B9\u5206\u6790",
  win_home_entry_calculator_label: "\u4F24\u5BB3\u8BA1\u7B97",
  win_home_entry_calculator_desc: "\u53CC\u5411\u4F24\u5BB3\u6A21\u62DF",
  win_home_entry_typechart_label: "\u5C5E\u6027\u514B\u5236",
  win_home_entry_typechart_desc: "18 \u7CFB\u514B\u5236\u5173\u7CFB\u8868",
  win_home_entry_data_label: "\u7CBE\u7075\u8BC4\u4EF7",
  win_home_entry_data_desc: "\u7EFC\u5408\u8BC4\u4EF7\u6392\u884C",
  win_home_hero_subtitle: "Windows \u684C\u9762\u7AEF \xB7 \u672C\u5730\u6570\u636E\u4E0E\u5BF9\u6218\u80FD\u529B\u5F00\u7BB1\u5373\u7528\uFF1B\u5728\u7EBF\u529F\u80FD\u9700\u5728\u8BBE\u7F6E\u9875\u914D\u7F6E\u670D\u52A1\u5668",
  win_home_hero_stats: "\u5DF2\u5185\u7F6E {{families}} \u4E2A\u7CBE\u7075\u5BB6\u65CF \xB7 {{skills}} \u4E2A\u6280\u80FD \xB7 18 \u7CFB\u514B\u5236\u8868",
  win_home_capability_local: "\u672C\u5730\u80FD\u529B\u5F00\u7BB1\u5373\u7528\uFF1A\u79CD\u5B50\u6570\u636E\uFF08\u7CBE\u7075/\u6280\u80FD/\u514B\u5236/\u672F\u8BED/\u8BC4\u4EF7\uFF09\u968F\u5E94\u7528\u6253\u5305\uFF0C\u65E0\u9700\u8054\u7F51\uFF1B\u5DE6\u53F3\u4E92\u640F\u3001AI \u5BF9\u6218\u4E3A\u672C\u5730\u5F15\u64CE\u7ED3\u7B97\uFF0C\u79BB\u7EBF\u53EF\u73A9\u3002",
  win_home_capability_online: "\u5728\u7EBF\u5BF9\u6218\uFF08\u5339\u914D / \u81EA\u5EFA\u623F\u95F4\uFF09\u3001\u6D88\u606F\u793E\u4EA4\u3001\u60AC\u6D6E\u6218\u6597\u52A9\u624B\u5DF2\u5185\u7F6E\uFF1A\u9700\u5728\u300C\u8BBE\u7F6E \u2192 \u670D\u52A1\u5668 / \u7F51\u5173\u300D\u914D\u7F6E\u670D\u52A1\u5668\u5730\u5740\u5E76\u767B\u5F55\u540E\u4F7F\u7528\u3002",
  win_settings_app_version: "\u5E94\u7528\u7248\u672C",
  win_settings_app_name: "\u5E94\u7528\u540D\u79F0",
  win_settings_link_about: "\u5173\u4E8E\u672C\u5E94\u7528",
  win_settings_link_about_desc: "\u529F\u80FD\u4ECB\u7ECD / \u516C\u544A / \u9080\u8BF7 / \u652F\u6301\u4F5C\u8005",
  win_settings_link_announcements: "\u5B98\u65B9\u516C\u544A",
  win_settings_link_announcements_desc: "\u7248\u672C\u52A8\u6001\u4E0E\u6570\u636E\u516C\u544A",
  win_settings_link_feedback: "\u610F\u89C1\u53CD\u9988",
  win_settings_link_feedback_desc: "\u95EE\u9898\u53CD\u9988\u4E0E\u5EFA\u8BAE\uFF08\u9700\u767B\u5F55\uFF09",
  win_settings_link_proposals: "\u6211\u7684\u6570\u636E\u63D0\u6848",
  win_settings_link_proposals_desc: "\u63D0\u4EA4 / \u8FFD\u8E2A\u6570\u636E\u4FEE\u6B63\u63D0\u6848\uFF08\u9700\u767B\u5F55\uFF09",
  win_settings_storage_title: "\u5B58\u50A8",
  win_settings_storage_desc_whitelist: "\xB7 \u6E05\u7406\u4EC5\u79FB\u9664\u53EF\u518D\u751F\u7F13\u5B58\uFF1B\u961F\u4F0D\uFF08loy.teams.v1\uFF09\u3001\u8349\u7A3F\u3001\u7CBE\u7075\u914D\u7F6E\u3001\u767B\u5F55\u6001\u3001\u4E3B\u9898\u3001\u8BED\u8A00\u3001\u7F51\u5173\u4E0E\u60AC\u6D6E\u52A9\u624B\u914D\u7F6E\u5747\u5728\u767D\u540D\u5355\u5185\u4FDD\u7559\u3002",
  win_settings_storage_desc_seed: "\xB7 \u79CD\u5B50\u6570\u636E\uFF08\u7CBE\u7075/\u6280\u80FD/\u514B\u5236/\u672F\u8BED/\u8BC4\u4EF7\uFF09\u968F\u5E94\u7528\u6253\u5305\uFF0C\u53EA\u8BFB\u3001\u65E0\u9700\u8054\u7F51\u3002",
  win_settings_storage_desc_teams: "\xB7 \u672C\u5730\u961F\u4F0D\u6301\u4E45\u5316\u5728\u5E94\u7528\u6570\u636E\u76EE\u5F55 teams.json\uFF08save_teams/load_teams/delete_team \u547D\u4EE4\uFF0CADR-005 \xA73.4\uFF09\uFF0C\u6D4F\u89C8\u5668\u672C\u5730\u5B58\u50A8\u4EC5\u4F5C\u540C\u6B65\u515C\u5E95\u955C\u50CF\uFF1B\u300C\u6E05\u7406\u7F13\u5B58\u300D\u4E0D\u4F1A\u89E6\u78B0\u8BE5\u6587\u4EF6\u3002",
  win_settings_theme_persist_hint: "\uFF08\u504F\u597D\u672C\u5730\u6301\u4E45\u5316\uFF0C\u4E0E Web \u7248\u540C\u6E90\uFF09",
  battle_event_counter: "\u5E94\u5BF9\uFF01",
  battle_event_crit: " \u66B4\u51FB!",
  battle_event_combo: "\uFF08\u8FDE\u51FB{{num}}\u6B21\uFF09",
  battle_event_damage: "{{name}} {{prefix}}{{skill}} \u2192 {{target}} -{{num}}{{crit}}{{combo}}\uFF08{{hp}}\uFF09",
  battle_event_faint: "{{name}} \u5012\u4E0B",
  battle_event_revive: "{{name}} \u590D\u6D3B\uFF08{{num}} HP\uFF09",
  battle_event_switch_in: "\u6362\u4E0A {{name}}",
  battle_event_resonance: "{{name}} \u5171\u9E23\u9B54\u6CD5\uFF08{{label}}\uFF09",
  battle_event_leader_transform: "{{name}} \u9996\u9886\u5316!",
  battle_event_form_transform: "{{name}} \u5F62\u6001\u8F6C\u5316",
  battle_event_status_applied: "{{name}} {{label}}{{stacks}}",
  battle_event_stacks: "\uFF08{{num}}\u5C42\uFF09",
  battle_event_status_tick: "{{name}} {{label}} -{{num}}",
  battle_event_status_cleared: "{{name}} \u5F02\u5E38\u6E05\u9664",
  battle_event_weather_clear: "\u5929\u6C14\u6062\u590D\u6674\u5929",
  battle_event_weather: "\u5929\u6C14\uFF1A{{label}}\uFF08{{num}}\u56DE\u5408\uFF09",
  battle_event_mark_applied: "{{name}} {{label}}\u5370\u8BB0{{stacks}}",
  battle_event_mark_consumed: "{{name}} {{label}}\u5F15\u7206{{stacks}}",
  battle_event_stat_changed: "{{name}} {{label}}{{delta}}",
  battle_event_trait: "{{name}}\u300C{{trait}}\u300D\u89E6\u53D1\uFF08{{brief}}\uFF09",
  battle_event_skill_used: "{{name}} {{prefix}}{{label}}\u300C{{skill}}\u300D",
  battle_event_unknown: "\u672A\u77E5\u4E8B\u4EF6: {{kind}}",
  battle_event_resonance_willpower: "\u610F\u5FD7\u5F3A\u5316",
  battle_event_resonance_evolution: "\u8FDB\u5316\u4E4B\u529B",
  battle_event_resonance_photosynthesis: "\u5149\u5408\u6CBB\u6108",
  battle_event_status_poison: "\u4E2D\u6BD2",
  battle_event_status_burn: "\u707C\u70E7",
  battle_event_status_freeze: "\u51BB\u7ED3",
  battle_event_status_parasite: "\u5BC4\u751F",
  battle_event_status_stun: "\u7729\u6655",
  battle_event_status_paralysis: "\u9EBB\u75F9",
  battle_event_weather_none: "\u6674\u5929",
  battle_event_mark_wet: "\u6E7F\u6DA6",
  battle_event_mark_dragon: "\u9F99\u7CFB",
  battle_event_mark_charge: "\u5145\u80FD",
  battle_event_mark_wind: "\u98CE\u7CFB",
  battle_event_mark_electric: "\u7535\u7CFB",
  battle_event_mark_photo: "\u5149\u7CFB",
  battle_event_mark_attack: "\u653B\u51FB",
  battle_event_mark_sprout: "\u840C\u82BD",
  battle_event_mark_slow: "\u8FDF\u7F13",
  battle_event_mark_spirit: "\u9B42\u7CFB",
  battle_event_mark_meteor: "\u661F\u9668",
  battle_event_mark_poison: "\u5267\u6BD2",
  battle_event_mark_thorn: "\u8346\u68D8",
  battle_event_mark_electric_induction: "\u5F15\u7535",
  battle_event_mark_dark_surge: "\u6697\u6D8C",
  battle_event_stat_attack: "\u7269\u653B",
  battle_event_stat_magic_attack: "\u9B54\u653B",
  battle_event_stat_defense: "\u7269\u9632",
  battle_event_stat_magic_defense: "\u9B54\u9632",
  battle_event_stat_speed: "\u901F\u5EA6",
  battle_event_stat_power: "\u6280\u80FD\u5A01\u529B",
  battle_event_category_defense: "\u9632\u5FA1",
  battle_event_category_status: "\u72B6\u6001",
  battle_view_mark_wet: "\u6E7F\u6F09",
  battle_view_mark_dragon: "\u9F99\u566C",
  battle_view_mark_charge: "\u84C4\u80FD",
  battle_view_mark_wind: "\u75BE\u98CE",
  battle_view_mark_electric: "\u611F\u7535",
  battle_view_mark_photo: "\u5149\u7206",
  battle_view_mark_attack: "\u731B\u653B",
  battle_view_mark_sprout: "\u840C\u53D1",
  battle_view_mark_spirit: "\u7075\u606F",
  battle_view_mark_slow: "\u8FDF\u7F13",
  battle_view_mark_meteor: "\u661F\u9668",
  battle_view_mark_poison: "\u5267\u6BD2",
  battle_view_mark_thorn: "\u8346\u523A",
  battle_view_mark_electric_induction: "\u611F\u7535\u79BB\u573A",
  battle_view_mark_dark_surge: "\u6697\u6D8C",
  battle_view_devotion_doze: "\u778C\u7761",
  battle_view_devotion_fly_cut: "\u98DE\u5207",
  battle_view_devotion_cocoon: "\u7ED3\u8327",
  battle_view_devotion_bind: "\u675F\u7F1A",
  battle_view_devotion_swarm: "\u7FA4\u805A",
  home_ad_badge: "\u5E7F\u544A",
  home_ad_placeholder_title: "\u5E7F\u544A\u4F4D\u62DB\u79DF\uFF08doge\uFF09"
};

// ../web-app/src/i18n/locales/en-US.json
var en_US_default = {
  app_name: "Loy Showdown",
  nav_showdown: "Showdown",
  nav_tools: "Tools",
  nav_party: "Party",
  nav_profile: "Profile",
  back: "Back",
  search_hint: "Supports multi-word fuzzy search",
  search: "Search",
  clear_search: "Clear search",
  clear_filters: "Clear filters",
  retry: "Retry",
  refresh: "Refresh",
  route_error_boundary_title: "Something went wrong. Please reload.",
  route_error_boundary_reload: "Reload Page",
  close: "Close",
  cancel: "Cancel",
  confirm: "Confirm",
  loading: "Loading\u2026",
  count_format: "{{count}} results",
  count_format_one: "{{count}} result",
  count_format_other: "{{count}} results",
  coming_soon: "Coming Soon",
  view_all: "View All",
  settings: "Settings",
  settings_update: "Update",
  settings_check_update: "Check App & Data Update",
  settings_check_update_desc: "Manually check for APK forced update and data hot update",
  settings_check_update_action: "Check Update",
  settings_analytics: "Battle Analytics",
  settings_season_overview: "Season Overview",
  settings_season_desc: "Jini usage rates / Popular lineups / Matchup win rates",
  settings_login_required: "Login to view battle analytics",
  settings_storage: "Storage",
  settings_clear_cache: "Clear Cache",
  settings_clear_action: "Clear",
  settings_battle: "Battle Settings",
  settings_about_ai_opponent: "About AI Opponent",
  settings_ai_info_mcts: "AI opponent decides with MCTS Monte Carlo tree search",
  settings_ai_info_experience: "Battle experience is identical to human players; results count normally",
  settings_ai_info_speed: "AI thinks about 2 seconds per turn, so you won't wait long",
  settings_ai_info_offline: "When off, only human matches; waits may be longer outside peak hours",
  settings_allow_ai: "Allow AI Opponent Matching",
  settings_allow_ai_on: "When enabled, battles can start automatically during matchmaking wait",
  settings_allow_ai_off: "Only match with human players, may require longer wait times",
  settings_accept_challenge: "Accept Battle Challenges",
  settings_challenge_on: "Receive battle invitations from other players while online",
  settings_challenge_off: `Disabled \u2014 won\\'t receive \\"Mysterious One\\" battle popups`,
  settings_display: "Display Settings",
  settings_theme: "Theme Mode",
  theme_light: "Light",
  theme_dark: "Dark",
  theme_system: "Follow System",
  settings_animation: "Animations",
  settings_language: "Language",
  language_chinese: "\u4E2D\u6587",
  language_english: "English",
  settings_privacy: "Privacy Settings",
  settings_hide_leaderboard: "Hide from Leaderboard",
  settings_hide_leaderboard_desc: "Your avatar and nickname won\\'t appear on the leaderboard",
  settings_hide_leaderboard_off: "Leaderboard displays your avatar and nickname when disabled",
  settings_remember_password: "Remember Password",
  settings_remember_password_desc: "Clear remembered login username when disabled (passwords never stored locally)",
  settings_feedback_screenshot: "Feedback / Screenshot Upload",
  settings_feedback_screenshot_desc: "Disable to stop attaching screenshots with feedback (recognition in development)",
  settings_privacy_policy: "Privacy Policy",
  settings_share: "Share",
  settings_share_bg: "Share Background Image",
  settings_share_bg_default: "Use default background",
  privacy_syncing: "Syncing\u2026",
  privacy_consented: "Consented: uploading anonymized battle stats & turn data. Tap to view/revoke.",
  privacy_not_consented: "Not consented: battle data will not be uploaded",
  privacy_status_syncing: "Status: Syncing\u2026",
  privacy_status_consented: "Status: Consented",
  privacy_status_not_consented: "Status: Not consented",
  privacy_dialog_title: "Privacy Policy",
  privacy_dialog_desc: "To improve game experience and AI battle quality, with your consent this app will upload:\n\\u2022 Anonymized battle statistics and turn-by-turn operation data\n\\u2022 Used only for AI training and balance analysis, not linked to personal identity\nYou may revoke consent at any time; uploads stop immediately upon revocation. Data generated during the consent period will be retained for statistical aggregation.",
  privacy_revoke: "Revoke Consent",
  privacy_revoke_success: "Consent revoked. Battle data will no longer be uploaded.",
  privacy_revoke_fail: "Revocation failed. Please try again later.",
  privacy_agree: "Agree to Privacy Policy",
  privacy_agree_success: "Privacy Policy agreed. Battle data upload started.",
  privacy_agree_fail: "Operation failed. Please try again later.",
  privacy_status_syncing_text: "Status: Syncing\u2026",
  privacy_status_consented_text: "Status: Consented",
  privacy_status_not_consented_text: "Status: Not consented",
  privacy_dialog_desc_text: "To improve game experience and AI battle quality, with your consent this app will upload:\n\u2022 Anonymized battle statistics (jini usage & win/loss, no personally identifiable fields);\n\u2022 Turn-by-turn decision data (for AI training & analysis).\n\nYou may revoke consent at any time; uploads stop immediately upon revocation. Data generated during the consent period will be retained for statistical aggregation.",
  privacy_loading: "Loading\u2026",
  showdown_messages: "Messages",
  showdown_self_battle: "Self Combat",
  showdown_self_battle_desc: "Control both sides in simulated battles",
  showdown_assistant: "Battle Assistant",
  showdown_assistant_desc: "Speed line / Nature IV inference / Lead-off recommendation",
  showdown_analytics: "Battle Analytics",
  showdown_analytics_desc: "Jini usage rates / Popular lineups / Matchup win rates",
  showdown_custom_room: "Custom Room",
  showdown_select_mode: "Select Battle Mode",
  showdown_start_match: "Start Matching",
  showdown_no_articles: "No articles yet",
  showdown_no_title: "Untitled article",
  showdown_random_pet: "Random Jini",
  showdown_unnamed_team: "Unnamed Team",
  showdown_edit_team: "Edit Current Lineup",
  showdown_switch_team: "Switch Team",
  showdown_new_team: "New",
  showdown_no_team: "No lineup selected. Tap to create or choose one.",
  showdown_need_login: "Online battle requires login",
  showdown_select_team_first: "Please select a battle team first",
  showdown_no_team_hint: 'No teams yet. Create one in \\"Party\\" first.',
  showdown_resonance_format: "Resonance: {{resonance}}",
  showdown_no_resonance: "No resonance magic",
  showdown_mode_66_single: "66 Singles",
  showdown_mode_66_double: "66 Doubles",
  showdown_mode_custom_room: "Custom Room",
  showdown_mode_ai_battle: "AI Battle",
  showdown_pet_count_format: "{{count}} jinies \xB7 {{note}}",
  pet_sort_pokedex_asc: "Dex \u2191",
  pet_sort_pokedex_desc: "Dex \u2193",
  pet_sort_name_asc: "Name \u2191",
  pet_sort_name_desc: "Name \u2193",
  pet_sort_total_desc: "BST \u2193",
  pet_sort_hp_desc: "HP \u2193",
  pet_sort_attack_desc: "Atk \u2193",
  pet_sort_magic_attack_desc: "SpA \u2193",
  pet_sort_defense_desc: "Def \u2193",
  pet_sort_magic_defense_desc: "SpD \u2193",
  pet_sort_speed_desc: "Spe \u2193",
  pet_sort_effective_default_desc: "Eff. Default \u2193",
  pet_sort_effective_attack_desc: "Eff. Atk \u2193",
  pet_sort_effective_magic_attack_desc: "Eff. SpA \u2193",
  pet_sort_effective_defense_desc: "Eff. Def \u2193",
  pet_sort_effective_magic_defense_desc: "Eff. SpD \u2193",
  pet_sort_star_value_desc: "Star Value \u2193",
  pet_sort_review_price_desc: "Coins \u2193",
  pet_feature_any: "Any",
  pet_feature_no_evolution: "No Evolution",
  pet_feature_highest: "Highest Stage",
  pet_feature_multi_form: "Multi Form",
  pet_feature_branch: "Branch Evolution",
  pet_feature_leader: "Leader Form",
  pet_list_full_format: "Temp lineup is full ({{current}}/{{max}})",
  skill_sort_name: "Name",
  skill_sort_power: "Power",
  skill_sort_cost: "Cost",
  profile_brand_subtitle: "Loy Showdown \xB7 Battle Platform v{{version}}",
  edit_profile_title: "Edit Profile",
  edit_profile_save: "Save",
  edit_profile_username: "Username",
  edit_profile_username_hint: "Set your username",
  edit_profile_username_rule: "3-20 characters, letters, numbers, underscores, or Chinese only",
  edit_profile_new_avatar: "New Avatar",
  edit_profile_avatar: "Avatar",
  edit_profile_change_avatar: "Change Avatar",
  edit_profile_change_avatar_hint: "Tap to change avatar",
  edit_profile_signature: "Signature",
  edit_profile_signature_hint: "Write something to introduce yourself",
  edit_profile_username_invalid: "Username must be 3-20 characters: letters, digits, underscore or Chinese",
  edit_profile_no_change: "No changes to save",
  edit_profile_privacy_title: "Privacy",
  edit_profile_privacy_followers: "Followers list visible",
  edit_profile_privacy_followers_on: "Everyone can see your followers list",
  edit_profile_privacy_followers_off: "Only you can see your followers list",
  edit_profile_privacy_following: "Following list visible",
  edit_profile_privacy_following_on: "Everyone can see your following list",
  edit_profile_privacy_following_off: "Only you can see your following list",
  edit_profile_privacy_profile_visible: "Profile visibility",
  edit_profile_privacy_public: "Public",
  edit_profile_privacy_private: "Private",
  edit_profile_privacy_public_hint: "Visible to everyone",
  edit_profile_privacy_private_hint: "Only visible to you",
  edit_profile_privacy_local_note: "Privacy settings are stored on this device (server sync not yet available)",
  edit_profile_avatar_too_large: "Image must be under 2MB",
  edit_profile_avatar_updated: "Avatar updated",
  edit_profile_avatar_read_failed: "Could not read the image, please try again",
  config_title: "Party",
  config_pet_tab: "Jini Build",
  config_team_tab: "Team Config",
  config_plaza_tab: "Team Plaza",
  config_pet_desc: "Manage jini builds (Nature / Bloodline / Skills / IVs)",
  config_pet_enter: "Enter Jini Build",
  config_plaza_desc: "Browse publicly shared lineup configurations",
  config_plaza_enter: "Enter Team Plaza",
  config_new_team: "New / Edit Team",
  config_no_team: "No teams yet",
  config_no_team_desc: "Tap the button above to create your first team",
  config_team_filled: "{{count}} / 6 jinies configured",
  tools_title: "Tools",
  tools_pet_dex: "Jini Dex",
  tools_pet_dex_desc: "Browse all jinies and forms by dex number",
  tools_skill_dex: "Skill Dex",
  tools_skill_dex_desc: "Browse all skill details and type matchups",
  tools_trait_dex: "Traits",
  tools_hub_search_hint: "Supports multi-word fuzzy search (Jinies / Traits / Skills)",
  tools_calculator: "Calculator",
  tools_calculator_desc: "Configure both sides\\' jinies for automatic damage calculation",
  tools_speed_ranking: "Speed Ranking",
  tools_speed_ranking_desc: "Jini speed rankings, grouped by same speed",
  tools_type_chart: "Class Chart",
  tools_type_chart_desc: "Class effectiveness lookup and full matrix",
  tools_transmission: "Transmission Sim",
  tools_transmission_desc: "Simulate skill transmission mechanics, view position changes",
  tools_terms: "Glossary",
  tools_terms_desc: "Marks, buffs, debuffs, weather and other term explanations",
  tools_data: "Data",
  tools_data_desc: "Jini usage rates, lineup win rates and other statistics",
  tools_ai_assistant: "AI Assistant",
  tools_ai_assistant_desc: "Bring your own API key; ask questions grounded in platform data",
  ai_assistant_title: "AI Assistant",
  ai_config_toggle: "Config",
  ai_conversations_toggle: "Chats",
  ai_not_configured_title: "Model not configured",
  ai_not_configured_desc: "Choose an API protocol, enter the model name and API endpoint, then save your own API key. The key is stored only in this browser and never uploaded to our servers.",
  ai_not_configured_action: "Configure",
  ai_empty_title: "Ask a question",
  ai_empty_desc: "For example: what are this week usage rates? What counters a Fire team?",
  ai_error_dismiss: "Dismiss",
  ai_input_placeholder: "Type your question\u2026 (Enter to send, Shift+Enter for a new line)",
  ai_send: "Send",
  ai_stop: "Stop",
  ai_style: "Answer style",
  ai_style_fact: "Facts",
  ai_style_advisor: "Advisor",
  ai_char_count: "{{used}}/{{max}}",
  ai_conversations: "Conversations",
  ai_new_conversation: "New chat",
  ai_conversations_empty: "No conversations yet",
  ai_conversation_untitled: "Untitled",
  ai_protocol: "API protocol",
  ai_protocol_hint: "The request path is appended automatically: {{path}}",
  ai_protocol_openai_chat: "OpenAI Chat Completions",
  ai_protocol_openai_responses: "OpenAI Responses",
  ai_protocol_anthropic: "Anthropic Messages",
  ai_model: "Model",
  ai_model_hint: "Check your provider docs, e.g. gpt-4o-mini, claude-3-5-sonnet",
  ai_model_placeholder: "Enter model name",
  ai_endpoint: "API endpoint",
  ai_endpoint_hint: "Enter the base URL only; {{path}} is appended automatically",
  ai_endpoint_placeholder: "https://api.example.com",
  ai_history_limit: "History window",
  ai_history_limit_hint: "Number of history messages sent with each request (0 = none)",
  ai_history_none: "No history",
  ai_key: "API Key",
  ai_key_placeholder: "Paste your API key",
  ai_key_placeholder_saved: "Saved; paste a new key to replace",
  ai_key_save: "Save",
  ai_key_clear: "Clear",
  ai_key_saved: "Saved",
  ai_key_local_note: "The key is stored only in this browser and never uploaded to our servers",
  ai_connectivity_idle: "Connection not checked yet",
  ai_connectivity_testing: "Checking connection\u2026",
  ai_connectivity_retest: "Check again",
  ai_connectivity_ok: "Connected; configuration works",
  ai_connectivity_invalid_request: "Incomplete configuration; fill in the model name and endpoint",
  ai_connectivity_auth: "API key is invalid or unauthorized; check and re-enter it",
  ai_connectivity_not_found: "Endpoint or model name not found; check your configuration",
  ai_connectivity_rate_limited: "Upstream rate limit hit; try again later",
  ai_connectivity_bad_request: "Upstream rejected the request; check the model name and endpoint",
  ai_connectivity_upstream: "Upstream service error; try again later",
  ai_connectivity_transport: "Cannot reach the endpoint; check your network or the endpoint URL",
  ai_connectivity_decode: "Upstream response could not be parsed; verify the protocol setting",
  ai_connectivity_unauthorized: "Session expired; sign in again and retry",
  ai_connectivity_timeout: "Check timed out; verify your network and retry",
  ai_connectivity_network: "Network error; check your connection and retry",
  ai_connectivity_server_unavailable: "Platform service not ready (outdated or failing backend); retry later or contact the maintainer",
  ai_usage: "Usage: {{input}} in / {{output}} out tokens",
  ai_caveat_window: "Scope: time windows use whole-day aggregation",
  ai_caveat_stats: "Scope: matches without snapshots are excluded",
  ai_error_privacy: "You must accept the privacy policy first",
  ai_error_bad_request: "Incomplete request; check the model name and endpoint",
  ai_error_too_long: "The question is too long; please shorten it",
  ai_error_moderation: "Content did not pass the safety review",
  ai_error_not_found: "Conversation not found or not owned by this account",
  ai_error_quota: "Daily quota reached; try again tomorrow",
  ai_error_upstream: "The model service is unavailable; try again later",
  ai_error_unauthorized: "Session expired; please sign in again",
  ai_error_timeout: "Request timed out; please retry",
  ai_error_network: "Network error; check your connection and retry",
  ai_error_stream: "Answer generation was interrupted",
  ai_error_unknown: "Something went wrong; please retry",
  tools_search_result_pets: "Jinies {{count}}",
  tools_search_result_skills: "Skills {{count}}",
  tools_search_result_terms: "Terms {{count}}",
  tools_no_result: "No matching results found",
  pet_list_title: "Jini Dex",
  pet_list_empty: "Jini list is empty",
  pet_list_no_match: "No matching jinies found",
  pet_list_no_match_hint: "Try adjusting search keywords (supports space-separated multi-word)",
  pet_list_search_hint: "Search jini name\u2026 (comma-separated for multi-word)",
  pet_list_temp_lineup: "Temp Lineup",
  pet_list_already_added: "This jini is already in the temp lineup",
  pet_list_full: "Temp lineup is full",
  pet_list_enter_keyword: "Enter keywords before searching",
  pet_list_filter_element: "Class",
  pet_list_filter_trait: "Trait",
  pet_list_sort: "Sort",
  pet_list_all: "All",
  pet_list_load_error: "Failed to load",
  pet_list_stat_base: "Base Stats {{value}}",
  pet_list_stat_hp: "HP {{value}}",
  pet_list_stat_attack: "ATK {{value}}",
  pet_list_stat_magic_attack: "MATK {{value}}",
  pet_list_stat_defense: "DEF {{value}}",
  pet_list_stat_magic_defense: "MDEF {{value}}",
  pet_list_stat_speed: "SPD {{value}}",
  pet_list_stat_effective: "Effective {{value}}",
  pet_list_stat_effective_attack: "Effective\xB7ATK {{value}}",
  pet_list_stat_effective_magic: "Effective\xB7MATK {{value}}",
  pet_list_stat_effective_defense: "Effective\xB7DEF {{value}}",
  pet_list_stat_effective_magic_defense: "Effective\xB7MDEF {{value}}",
  pet_list_filter_trait_label: "Ability",
  pet_list_filter_skill_label: "Skill",
  skill_list_title: "Skill Dex",
  skill_list_empty: "No matching skills",
  skill_list_empty_hint: "Try adjusting search criteria or filters",
  skill_list_filter_element: "Class",
  skill_list_filter_category: "Category",
  skill_list_sort: "Sort",
  skill_list_all: "All",
  skill_list_load_error: "Failed to load",
  skill_list_cost: "Cost {{cost}}",
  skill_list_power: "Power {{power}}",
  skill_list_no_power: "No Power",
  skill_list_priority: "Pri",
  skill_category_physical: "Physical",
  skill_category_magical: "Magical",
  skill_category_status: "Status",
  skill_category_defense: "Defense",
  skill_category_format: "{{category}}",
  multi_group_count_format: "{{count}} jinies",
  multi_group_header_format: "{{group}} ({{count}} jinies)",
  online_battle_title_matchmaking: "Online Matching",
  online_battle_title_ready: "Lead-off Confirmation",
  online_battle_title_ended: "Match Settlement",
  online_battle_title_error: "Match Error",
  online_battle_title_default: "Online Battle",
  online_battle_content_desc_back: "Back",
  online_battle_loading_entering: "Entering battle\u2026",
  online_battle_loading_ai_fallback: "Match timed out, switching to local AI battle\u2026",
  online_battle_loading_lineup: "Loading lineup\u2026",
  online_battle_loading_battlefield: "Entering battlefield\u2026",
  online_battle_loading_settling: "Settling\u2026",
  online_battle_error_default: "An error occurred in the match",
  online_battle_matchmaking_matching: "Matching with online players\u2026",
  online_battle_matchmaking_waited: "Waited {{seconds}} seconds",
  online_battle_matchmaking_cancel: "Cancel Matching",
  online_battle_matchmaking_invite_sent: "Battle invitation sent to online player",
  online_battle_ready_select_starter: "Select lead-off jini",
  online_battle_ready_both_confirmed: "Both sides confirmed, battle starting\u2026",
  online_battle_ready_enemy_confirmed: "Opponent confirmed lead-off, please confirm\u2026",
  online_battle_ready_my_confirmed: "Lead-off confirmed, waiting for opponent\u2026",
  online_battle_ready_waiting: "Waiting for both sides to confirm lead-off ({{seconds}}s)",
  online_battle_ready_confirmed: "Confirmed",
  online_battle_ready_confirm_position: "Confirm lead-off (Position {{position}})",
  online_battle_ready_enemy_team: "Opponent team (lead-off preview)",
  online_battle_ready_pet_detail: "View details",
  online_battle_ready_nature: "Nature: {{nature}}",
  online_battle_reconnect_opponent_disconnected: "Opponent disconnected, will reconnect in {{seconds}} seconds. Timeout results in defeat",
  online_battle_reconnect_self_disconnected: "Connection lost, reconnecting\u2026 ({{seconds}} seconds)",
  online_battle_reconnect_now: "Reconnect Now",
  online_battle_action_cannot_act: "Current jini cannot act",
  online_battle_action_no_skill: "No usable skills",
  online_battle_action_switch: "Switch",
  online_battle_action_resonance: "Resonance",
  online_battle_action_forfeit: "Forfeit",
  online_battle_switch_force_title: "Forced Switch ({{pet}})",
  online_battle_switch_faint: "Fainted",
  online_battle_team_status_fainted: "Fainted",
  online_battle_team_status_alive: "Alive {{alive}}/{{total}}",
  online_battle_switch_switch: "Switch",
  online_battle_switch_no_available: "No jinies available to switch in",
  online_battle_switch_select: "Select jini to switch in",
  online_battle_evolution_title: "Choose Evolution Direction",
  online_battle_skill_choice_title: "Choose Skill Branch",
  online_battle_skill_choice_light: "Light",
  online_battle_skill_choice_dark: "Dark",
  online_battle_result_summary: "{{turns}} turns total \xB7 Reason: {{reason}}",
  online_battle_ended_return: "Return",
  online_battle_reason_forfeit: "Opponent forfeited",
  online_battle_reason_max_turns: "Turn limit reached",
  online_battle_reason_lives_depleted: "Lives depleted",
  online_battle_reason_all_fainted: "All jinies fainted",
  online_battle_reason_opponent_timeout: "Opponent timed out",
  online_battle_reason_cancelled: "Match cancelled",
  login_title: "Account",
  login_tab_login: "Login",
  login_tab_register: "Register",
  login_welcome_back: "Welcome Back",
  login_email_username_label: "Email / Username",
  login_email_username_placeholder: "Enter registered email or username (dual-channel transitional period)",
  login_password_label: "Password",
  login_forgot_password: "Forgot Password?",
  login_remember_password: "Remember Password",
  login_button: "Login",
  login_go_register: "Don\\'t have an account? Register",
  register_heading: "Create Account",
  register_username_label: "Username",
  register_username_placeholder: "3-20 characters, letters / numbers / underscore / Chinese",
  register_password_label: "Password",
  register_password_placeholder: "At least 6 characters, with letters and numbers",
  register_email_label: "Email",
  register_email_placeholder: "Enter email address (login credential, verification required)",
  register_email_code_label: "Email Verification Code",
  register_email_code_placeholder: "6-digit code",
  register_email_required: "Please enter your email first",
  register_code_sent: "Verification code sent to email, valid for 5 minutes",
  register_get_code: "Get Verification Code",
  register_consent_prefix: "I have read and agree to ",
  register_agreement: "User Agreement",
  register_privacy_policy: "Privacy Policy",
  register_err_username_length: "Username must be 3-20 characters",
  register_err_password_length: "Password must be at least 6 characters",
  register_err_email_required: "Please enter your email",
  register_err_agree_agreement: "Please agree to the User Agreement first",
  register_err_agree_privacy: "Please agree to the Privacy Policy first",
  register_err_code_length: "Please enter the 6-digit email verification code",
  login_err_username_required: "Enter your email or username",
  login_err_password_required: "Enter your password",
  login_err_email_taken: "This email is already registered, please log in",
  login_err_rate_limited: "Requests too frequent, please try again in 60 seconds",
  login_err_daily_limit: "Daily sending limit reached, please try again tomorrow",
  login_err_mail_send_failed: "Email service is unavailable, please try again later",
  login_err_invalid_email: "Invalid email format.",
  login_err_operation_failed: "Operation failed, please try again later",
  register_err_username_required: "Enter a username",
  register_err_password_required: "Enter a password",
  register_button: "Register",
  register_go_login: "Already have an account? Login",
  profile_title: "Profile",
  profile_battle_history: "Battle History",
  profile_leaderboard: "Leaderboard",
  profile_win_rate: "Win Rate",
  profile_settings_section: "Settings",
  profile_homepage: "My Homepage",
  profile_homepage_desc: "View homepage, jini training, lineup sharing",
  profile_email: "Email",
  profile_email_unbound: "Unbound",
  profile_appearance: "Appearance",
  profile_more_settings: "More Settings",
  profile_more_settings_desc: "Battle settings, privacy settings",
  profile_logout: "Log Out",
  profile_logout_desc: "Clear current account session",
  profile_about_section: "About",
  profile_about: "About",
  profile_logout_confirm: "Log Out",
  profile_logout_confirm_text: "Are you sure you want to log out? You\\'ll need to log in again for online matching.",
  profile_logout_action: "Log Out",
  profile_validating: "Validating session\u2026",
  profile_click_login: "Tap to Login",
  profile_login_desc: "Login to sync lineups, battle records, and rating",
  profile_coins: "Loy Coins: {{coins}}",
  profile_coins_value: "Loy Coins: {{coins}}",
  profile_invite_desc: "Invite friends to earn Loy Coins",
  profile_login: "Login",
  profile_analytics_desc: "In-depth analysis, operation suggestions, opponent profiles",
  profile_appearance_title: "Appearance Settings",
  profile_theme_auto: "Auto-switch day/night mode",
  profile_theme_system: "Follow System",
  profile_theme_light: "Day Mode",
  profile_theme_dark: "Night Mode",
  profile_ai_banner_title: "AI Advanced Assistant \xB7 Coming Soon",
  profile_ai_banner_toast: "AI advanced features coming soon",
  profile_ai_banner_subtitle: "Deep analysis, move advice, opponent insights",
  profile_id_rating: "ID: {{id}}... \xB7 Rating {{rating}}",
  leaderboard_title: "Leaderboard",
  leaderboard_back: "Back",
  leaderboard_load_failed: "Failed to load",
  leaderboard_retry: "Retry",
  leaderboard_load_more_failed: "Failed to load more, please check your network and retry",
  leaderboard_total_players: "{{num}} players ranked",
  leaderboard_ai_tag: "AI",
  leaderboard_not_generated: "Leaderboard not yet generated",
  leaderboard_update_time: "Updates daily at 4:00",
  leaderboard_win_rate: "Win Rate",
  leaderboard_stats_total: "Total Matches",
  leaderboard_stats_wins: "Wins",
  leaderboard_stats_losses: "Losses",
  leaderboard_my_rank: "My Rank",
  leaderboard_footer_format: "{{count}} players on the board",
  leaderboard_anonymous: "Anonymous",
  leaderboard_battle_stats_format: "{{count}} matches \xB7 Win rate {{rate}}",
  leaderboard_rating: "Rating",
  leaderboard_me_tag: "Me",
  forgot_title: "Forgot Password",
  forgot_reset_success: "Password reset successful",
  forgot_email_label: "Email",
  forgot_email_placeholder: "Enter the email linked to your account",
  forgot_code_label: "Verification Code",
  forgot_code_placeholder: "6-digit verification code",
  forgot_send_code: "Get Verification Code",
  forgot_new_password_label: "New Password",
  forgot_new_password_placeholder: "At least 6 characters, with letters and numbers",
  forgot_confirm_password_label: "Confirm New Password",
  forgot_confirm_password_placeholder: "Re-enter new password",
  forgot_hide_password: "Hide Password",
  forgot_show_password: "Show Password",
  forgot_reset_button: "Reset Password",
  forgot_intro_title: "Reset Password via Email",
  forgot_intro_body: "A verification code will be sent to your linked email, valid for 5 minutes. If the email is not linked or unverified, you won\\'t receive the code.",
  forgot_err_fields_required: "Please fill in the email, verification code and new password",
  forgot_err_password_mismatch: "The two new passwords do not match",
  forgot_err_code_invalid: "Invalid or expired verification code, please request a new one",
  forgot_err_reset_failed: "Password reset failed, please try again later",
  email_bind_title_bind: "Bind Email",
  email_bind_title_change: "Change Email",
  email_bind_email_label: "Email",
  email_bind_new_email_label: "New Email",
  email_bind_email_placeholder: "Enter email address",
  email_bind_current_password_label: "Current Password",
  email_bind_current_password_placeholder: "Current password required to change binding",
  email_bind_code_label: "Verification Code",
  email_bind_code_placeholder: "6-digit verification code",
  email_bind_send_code: "Get Verification Code",
  email_bind_confirm_bind: "Confirm Binding",
  email_bind_confirm_change: "Confirm Change",
  email_bind_intro_body_bind: "After binding your email, you can use it for account login, password recovery, and receiving important notifications. Verification code will be sent via email, valid for 5 minutes.",
  email_bind_intro_body_change: "After changing your bound email, the previous email will immediately become invalid. Verification code is valid for 5 minutes.",
  email_bind_current_email_label: "Current Email",
  email_bind_not_set: "Not Set",
  email_bind_change: "Change",
  battle_assistant_title: "Battle Assistant",
  battle_assistant_reset: "Reset",
  battle_assistant_step1_title: "Our Lineup Selection",
  battle_assistant_step2_title: "Enemy Jini Selection",
  battle_assistant_step3_title: "Lead-off Selection",
  battle_assistant_start_analyze: "Start Analysis",
  battle_assistant_start_analyze_disabled: "Analysis available when both lineups have 6 jinies",
  battle_assistant_enemy_inference_title: "Enemy Nature & IV Inference",
  battle_assistant_my_starter: "Our Lead-off",
  battle_assistant_enemy_starter: "Enemy Lead-off",
  battle_assistant_start_battle: "Start Battle",
  battle_assistant_starter_hint: "Tap jini portraits on both sides to select lead-off. Start the battle once both are chosen.",
  battle_assistant_select_team_first: "Please select your team first",
  battle_assistant_local_simulation: "Local Simulation (Self Combat)",
  battle_assistant_floating_started: "Floating battle started, switch to the game to begin",
  battle_assistant_overlay_permission_title: "Overlay Permission Required",
  battle_assistant_overlay_permission_desc: '"Start Battle" requires the "Display over other apps" permission to show the floating battle assistant. Please enable it in system settings.',
  battle_assistant_go_authorize: "Go Authorize",
  battle_assistant_speed_line_compare: "Speed Line Comparison",
  battle_assistant_speed_line: "Speed Line",
  battle_assistant_speed_legend_me: "Our Side (Confirmed)",
  battle_assistant_speed_legend_enemy: "Enemy (Speed Range)",
  battle_assistant_speed_fastest_format: "Our fastest: {{name}} ({{value}})",
  battle_assistant_speed_enemy_count_format: "\xB7 Enemy {{count}} jinies",
  battle_assistant_click_to_view: "Tap to View",
  battle_assistant_speed_value_format: "Speed {{value}}",
  battle_assistant_iv_range_format: "Speed IV: {{range}}",
  battle_assistant_lead_suggestion: "Lead-off Suggestion",
  battle_assistant_click_select_team: "Tap to select our lineup",
  battle_assistant_unnamed_team: "Unnamed Team",
  battle_assistant_team_pet_count_format: "{{count}} jinies \xB7 Tap to switch",
  battle_assistant_select_team: "Select Our Lineup",
  battle_assistant_team_picker_count_full: "{{count}} jinies",
  battle_assistant_team_picker_count_incomplete: "{{count}} jinies (lineup incomplete, need 6)",
  battle_assistant_remove: "Remove",
  battle_assistant_select: "Select",
  battle_assistant_locked: "Locked",
  battle_assistant_close: "Close",
  legal_service_title: "Software License & Service Agreement",
  legal_privacy_guide_title: "Privacy Protection Guide",
  legal_default_user_agreement_title: "User Agreement",
  legal_default_privacy_policy_title: "Privacy Policy",
  legal_user_agreement_title_1: "I. Acceptance of Agreement",
  legal_user_agreement_title_2: "II. Service Description",
  legal_user_agreement_title_3: "III. Account Registration & Usage",
  legal_user_agreement_title_4: "IV. Intellectual Property & Copyright (Important)",
  legal_user_agreement_title_5: "V. Disclaimers",
  legal_user_agreement_title_6: "VI. User Conduct Standards",
  legal_user_agreement_title_7: "VII. Service Changes & Termination",
  legal_user_agreement_title_8: "VIII. Privacy Policy Reference",
  legal_user_agreement_title_9: "IX. Dispute Resolution & Applicable Law",
  legal_user_agreement_title_10: "X. Contact Us",
  legal_user_agreement_body_1: 'Welcome to Loy Showdown (hereinafter referred to as "this Service"). Before using this Service, please read and fully understand this Agreement and the Privacy Policy. By clicking "Agree" or using this Service, you indicate that you have read, understood, and agree to all terms of this Agreement. If you do not agree to any term, please do not use this Service.',
  legal_user_agreement_body_2: "1. This Service is an unofficial battle assistant and data tool for Roco Kingdom players, providing lineup management, battle records, AI advisor, jini dex, and other features.\n2. This Service is not affiliated with Tencent and has no official relationship or cooperation with Roco Kingdom.\n3. This Service provides functionality through local recognition and proprietary data interfaces. Real-time consistency with the official game version is not guaranteed.",
  legal_user_agreement_body_3: "1. You are responsible for all activities under your account and must safeguard your login credentials.\n2. You promise to provide true and accurate registration information and are responsible for its accuracy.\n3. We reserve the right to suspend or terminate your account and services if you violate this Agreement or applicable laws.\n4. Account ownership belongs to the operator; you only have usage rights.",
  legal_user_agreement_body_4: "1. Game Data & Resource Ownership: The copyright and related rights of all Roco Kingdom game data, names, images, art assets, skill/trait descriptions used in this Service belong to Tencent. This Service\\'s use of such content is limited to non-commercial personal reference for players.\n2. Proprietary Content: Except for the aforementioned third-party content, the software, UI design, original algorithms, and documentation of this Service are owned by the operator.\n3. Usage Restrictions: Without Tencent\\'s written permission, you may not use game-related data from this Service for commercial purposes, redistribution, or profit.\n4. If a rights holder believes this Service contains infringing content, please notify us via the contact information below, and we will promptly address it.",
  legal_user_agreement_body_5: "1. Unofficial Nature: This Service is a third-party unofficial tool. Data, suggestions, and AI analysis results are for reference only and do not constitute any official guidance. The operator is not liable for any direct or indirect losses from using this Service.\n2. Data Accuracy: We strive to ensure data accuracy but are not liable for data errors, delays, or omissions.\n3. Overlay & Screen Capture: The overlay and screen capture features process locally and do not upload your game screen. However, the operator is not liable for functional issues caused by system compatibility or permission changes.\n4. Third-Party Services: Optional features like sample contribution involve third-party storage (Cloudflare), whose availability is subject to third-party constraints.\n5. Force Majeure: The operator is not liable for service interruptions or data loss caused by network failures, hacker attacks, natural disasters, or other force majeure events.",
  legal_user_agreement_body_6: "You must not use this Service to:\n1. Violate any laws, regulations, or public morality;\n2. Interfere with or disrupt the normal operation of this Service or network security;\n3. Reverse engineer, crack, or unauthorizedly scrape data from this Service;\n4. Use this Service for any commercial profit or unfair competition;\n5. Infringe upon any third-party intellectual property or other legitimate rights.\nViolating the above standards, we reserve the right to immediately terminate services and pursue legal action.",
  legal_user_agreement_body_7: "1. We may change, suspend, or terminate some or all services due to business adjustments, technical upgrades, or other reasons, with reasonable advance notice.\n2. You may stop using and delete your account at any time.",
  legal_user_agreement_body_8: "Personal information processing rules of this Service are governed by the Privacy Policy, which is an integral part of this Agreement.",
  legal_user_agreement_body_9: "1. The formation, execution, interpretation, and dispute resolution of this Agreement are governed by the laws of the People\\'s Republic of China (mainland).\n2. Any disputes arising from or related to this Agreement should be resolved through friendly negotiation. If negotiation fails, either party may file a lawsuit with the competent people\\'s court where the operator is located.",
  legal_user_agreement_body_10: 'Email: [Operator Contact Email]\nFor intellectual property infringement notices, please indicate "Infringement Notice" in the email subject and provide proof of ownership.\n\nThis Agreement, together with the Privacy Policy, constitutes the complete agreement for your use of this Service.',
  legal_privacy_policy_title_1: "I. Who We Are",
  legal_privacy_policy_title_2_1: "II (1) Account & Login Information (Business Necessary, Usage Implies Consent)",
  legal_privacy_policy_title_2_2: "II (2) Remember Password Credentials (Consent-Based, Revocable)",
  legal_privacy_policy_title_2_3: "II (3) User Feedback (Consent-Based, Revocable)",
  legal_privacy_policy_title_2_4: "II (4) Screen Capture & Local Recognition (Local Processing, Not Uploaded)",
  legal_privacy_policy_title_2_5: "II (5) Battle Statistics & Turn Data (Contract Necessary; Upload Controlled by Privacy Policy Consent)",
  legal_privacy_policy_title_2_6: "II (6) Error & Crash Data (Anonymous Batch Reporting)",
  legal_privacy_policy_title_2_7: "II (7) Optional: Sample Contribution (Off by Default, Requires Separate Authorization)",
  legal_privacy_policy_title_2_8: "II (8) Optional: Push Identifier (Unified Samples, Off by Default, Requires Separate Authorization)",
  legal_privacy_policy_title_3: "III. Permission Description",
  legal_privacy_policy_title_4: "IV. Data Storage & Sharing",
  legal_privacy_policy_title_5: "V. Your Rights (PIPL Articles 44-47)",
  legal_privacy_policy_title_6: "VI. Minor Protection",
  legal_privacy_policy_title_7: "VII. Policy Changes",
  legal_privacy_policy_title_8: "VIII. Contact Us",
  legal_privacy_policy_body_1: "This Privacy Policy applies to the Loy Showdown Android client.\nOperator: [Operator Name]; Contact Email: [Privacy Contact Email]\nIf you have any questions about this policy, please contact us via the above email.",
  legal_privacy_policy_body_2_1: 'To provide account login, cloud lineup sync, and other services, we collect and process: username, password, email, nickname (registration/login/email binding/password reset, encrypted transmission to our servers, password stored locally with AES-256-GCM encryption), device platform identifier (account-device binding, multi-platform session management), login token, account identifier and rating profile (stored locally with Android EncryptedSharedPreferences encryption).\nThe above information is contractually necessary for core services. Using account features implies consent. You may choose "No Login Mode" or delete your account if you prefer not to provide this information.',
  legal_privacy_policy_body_2_2: 'If you opt in to "Remember Password," we save your username and password locally on your device in AES-256-GCM encrypted form (not plaintext) for pre-filling the next login. You can disable this in settings at any time to erase the credentials.',
  legal_privacy_policy_body_2_3: 'When you submit feedback through the "Feedback" feature, we collect your content along with device model, system version, and other environment information needed to locate the issue, plus any screenshots you attach. Screenshot attachments with feedback can be disabled separately in settings ("Feedback / Screenshot Upload" toggle).',
  legal_privacy_policy_body_2_4: "This app provides floating window battle assistance. Screen capture via the system MediaProjection is required to recognize battle scenes. Captured frames are processed locally on your device via local OCR models and are not uploaded to any server. You may revoke the overlay and screenshot permissions in system settings at any time.",
  legal_privacy_policy_body_2_5: "When you battle after logging in, we collect and upload: anonymized battle statistics (battle results, turn count, match type, timestamp \u2014 identity information removed before upload), turn-by-turn event data, and turn-by-turn 312-dimensional state features (numerical vectors, no text).\nThe above data is contractually necessary for battle analysis services. Upload is controlled by your Privacy Policy consent status: separate opt-in required at registration, revocable via Settings \u2192 Privacy Settings \u2192 Privacy Policy. Upon revocation, uploads stop immediately and the local upload queue is cleared. Data generated during the consent period will be retained for statistical aggregation.",
  legal_privacy_policy_body_2_6: "To troubleshoot and fix issues, when the app encounters errors or crashes, data is temporarily stored locally then batch-reported: device OS version, app version, device model, error messages and crash stacks, anonymous device identifier (generated on first use, random, contains no personal information), and account identifier when logged in. Reporting is anonymous (even without login, crash data is reported), used only for issue diagnosis, and does not collect your input content, chat history, etc.",
  legal_privacy_policy_body_2_7: "With your explicit authorization, game battle frames (recognition frames and labels) may be batch-uploaded to Cloudflare R2 to continuously improve AI battle capabilities. This feature is off by default; enabling requires both a local toggle and server-side master switch (dual gate). Only game battle frames are collected \u2014 no identity, chat, or other app content. Device identifiers are anonymized via hash prefix. Revocable in settings at any time; upon revocation, collection stops and locally cached samples are deleted.",
  legal_privacy_policy_body_2_8: "To train and calibrate the battle frame recognition model, with your explicit authorization, recognition results (jini names, forms, and confidence per slot) and recognition frame screenshots, along with scene information and anonymized device identifier (hash prefix), are uploaded to our servers. This feature is off by default and also requires dual gate authorization. Revocable in settings at any time.",
  legal_privacy_policy_body_3: "\u2022 INTERNET: Account, sync, feedback, and other network features;\n\u2022 SYSTEM_ALERT_WINDOW: Floating window battle assistance;\n\u2022 FOREGROUND_SERVICE / FOREGROUND_SERVICE_MEDIA_PROJECTION: Foreground screenshot service;\n\u2022 FOREGROUND_SERVICE_SPECIAL_USE: Floating ball foreground service (battle recognition / recording resident);\n\u2022 POST_NOTIFICATIONS: Push notifications.",
  legal_privacy_policy_body_4: '\u2022 Storage Location: Account, battle, and feedback data stored on our servers; "Push Identifier" samples stored on our servers; "Sample Contribution" frames stored on Cloudflare R2; local credentials and cache stored in device encrypted storage.\n\u2022 Retention Period: Data retained only as long as necessary for the purposes described in this policy. After you revoke consent or delete your account, corresponding data will be deleted or anonymized within a reasonable period (except where retention is required by law).\n\u2022 Third-Party Sharing: Only when you authorize "Sample Contribution" are battle frames stored on Cloudflare R2. We do not sell your personal information to advertisers.\n\u2022 Public Disclosure: We do not share your personal information except as required by law or with your separate consent.',
  legal_privacy_policy_body_5: 'You may exercise the following rights through the settings page or contact email: view/copy account information, correct inaccurate information, delete personal information, revoke consent (fine-grained revocation for "Remember Password", "Feedback/Screenshot", "Sample Contribution", "Push Identifier"; battle statistics upload stops when Privacy Policy overall consent is revoked), delete account, transfer personal information (if technically feasible).\nRevoking consent does not affect the validity of processing activities carried out before the revocation.',
  legal_privacy_policy_body_6: "If you are under 18 years of age, please read this policy and use this app under the guidance of a guardian. We do not intentionally collect minors\\' personal information. If accidental collection is discovered, data will be promptly deleted.",
  legal_privacy_policy_body_7: "We may revise this policy from time to time. Major changes will be notified via in-app announcements or popups, with necessary consent obtained before taking effect.",
  legal_privacy_policy_body_8: "If you have any questions or complaints about this policy or personal information handling, please contact us via:\nEmail: [Privacy Contact Email]. We will respond within a reasonable period.",
  about_title: "About",
  about_back: "Back",
  about_app_name: "Loy Showdown Platform",
  about_version_format: "App Version: v{{version}}",
  about_pack_version_format: "Data Pack Version: v{{version}}",
  about_invite: "Invite & Earn",
  about_feature_intro: "Features",
  about_feedback: "Feedback",
  about_bug_report: "Bug Report",
  about_announcements: "Update Announcements",
  about_check_update: "Check for Updates",
  about_support_author: "Support the Author",
  about_legal_service: "Software License & Service Agreement",
  about_privacy_summary: "Privacy Protection Guide Summary",
  about_privacy_guide: "Privacy Protection Guide",
  about_footer_contact: "Contact: Bilibili Tang Xuhe",
  about_footer_icp: "ICP Filing No.: To be filled",
  about_footer_algorithm: "Algorithm Filing Info: To be filled",
  about_dismiss: "Got It",
  about_got_it: "OK",
  about_feature_showdown_title: "Showdown Battle",
  about_feature_showdown_desc: "Faithful to Roco Kingdom battle rules, real-time opponent matching",
  about_feature_tools_title: "Tools",
  about_feature_tools_desc: "Supports fuzzy search and multi-criteria queries",
  about_feature_pokedex_title: "Jini & Skill Dex",
  about_feature_pokedex_desc: "Complete skill library",
  about_feature_calc_title: "Damage Calculator",
  about_feature_calc_desc: "Precise skill damage calculation",
  about_feature_speed_title: "Speed Line",
  about_feature_speed_desc: "Supports viewing by form and other dimensions",
  about_feature_team_title: "Team Configuration",
  about_feature_team_desc: "Supports image and lineup code import/export",
  about_feature_type_chart_title: "Class Chart",
  about_feature_type_chart_desc: "Visualize class effectiveness relationships",
  about_feature_other_title: "Other Features",
  about_feature_other_desc: "Coming soon\u2026",
  about_privacy_collect_title: "Information Collected",
  about_privacy_local_title: "Local Processing",
  about_privacy_consent_title: "Consent & Revocation",
  about_privacy_rights_title: "Your Rights",
  about_privacy_contact_title: "Contact Us",
  about_checking_update: "Checking for updates\u2026",
  about_check_update_latest: "You're on the latest version.",
  about_check_update_found: "New version found: {{buildId}}. Refreshing\u2026",
  about_check_update_failed: "Check failed: {{message}}",
  about_legal_not_provided: "Not available yet. Stay tuned.",
  article_editor_title: "Edit Article",
  article_editor_publish: "Publish",
  article_editor_confirm: "OK",
  article_editor_publish_reward_format: "{{base}}, publish reward +{{amount}} Loy Coins",
  article_editor_title_label: "Title",
  article_editor_title_hint: "Enter article title\u2026",
  article_editor_cover_label: "Cover Image",
  article_editor_add_cover: "Add Cover",
  article_editor_click_to_add_cover: "Tap to add cover",
  article_editor_content_label: "Body Content",
  article_editor_char_count_format: "{{num}} chars",
  article_editor_toolbar_bold: "Bold",
  article_editor_toolbar_italic: "Italic",
  article_editor_toolbar_underline: "Underline",
  article_editor_toolbar_heading1: "Heading 1",
  article_editor_toolbar_heading2: "Heading 2",
  article_editor_toolbar_quote: "Quote",
  article_editor_toolbar_list: "List",
  article_editor_tag_label: "Tags",
  article_editor_remove_tag_format: "Remove tag {{tag}}",
  article_editor_tag_input_hint: "Enter tag then press Enter to add\u2026",
  article_editor_add_tag: "Add Tag",
  article_editor_summary_label: "Summary (optional)",
  article_editor_summary_hint: "Briefly describe the article; leave blank to auto-generate from content",
  article_editor_reward_suffix: " \xB7 reward +{{amount}} Loy Coins",
  support_title: "Support the Author",
  support_app_name: "Loy Showdown Platform",
  support_developer_info: "Developer: Loy Studio",
  support_thanks_subtitle: "Thank you for your support",
  support_rate_title: "Rate & Support",
  support_rate_heading: "Five-Star Rating",
  support_rate_desc: "A good rating in the app store is our greatest encouragement",
  support_rate_arrow: "Go",
  support_sponsor_title: "Sponsor Development",
  support_sponsor_heading: "Buy the Developer a Coffee",
  support_sponsor_desc: "Your sponsorship goes toward server maintenance and continued development",
  support_select_amount: "Select Amount",
  support_custom_amount_label: "Enter amount (CNY)",
  support_sponsor_button_format: "Sponsor {{amount}} CNY",
  support_share_title: "Recommend to Friends",
  support_share_intent_text: 'Try \\"Loy Showdown Platform\\" \u2014 a great jini battle assistant tool!\nDownload: https://loyshowdown.com/download',
  support_share_chooser: "Share via",
  support_share_heading: "Share with Friends",
  support_share_desc: "Recommend this app to your friends",
  support_share_arrow: "Share",
  support_thanks_title: "Thank You!",
  support_thanks_desc: "Every encouragement is our motivation to keep going.\nLoy Studio will continue to bring you a better experience.",
  support_qr_title: "Donation QR Codes",
  support_qr_wechat: "WeChat QR Code",
  support_qr_alipay: "Alipay QR Code",
  support_qr_wechat_placeholder: "WeChat QR code not available yet",
  support_qr_alipay_placeholder: "Alipay QR code not available yet",
  chat_unknown_user: "Unknown User",
  chat_status_online: "Online",
  chat_cd_back: "Back",
  chat_cd_refresh: "Refresh",
  chat_cd_settings: "Chat Settings",
  chat_input_placeholder: "Type a message\u2026",
  chat_cd_send: "Send",
  chat_recall_title: "Recall Message",
  chat_recall_message: "After recalling, both sides will no longer see this message. Confirm recall?",
  chat_recall_confirm: "Recall",
  chat_recall_cancel: "Cancel",
  chat_recalled_text: "Message recalled",
  chat_empty_hint: "Start your conversation",
  chat_load_failed: "Failed to load messages",
  chat_retry: "Retry",
  feedback_title: "Feedback",
  feedback_back: "Back",
  feedback_confirm: "OK",
  feedback_tab_submit: "Submit Feedback",
  feedback_tab_mine: "My Submissions",
  feedback_login_required_title: "Login to Submit Feedback",
  feedback_login_required_desc: "Login to submit data errors, UI issues, or feature suggestions",
  feedback_go_login: "Go Login",
  feedback_section_content: "Feedback Content *",
  feedback_content_placeholder: "Describe the issue or suggestion you have\u2026",
  feedback_section_type: "Feedback Type *",
  feedback_section_screenshot: "Screenshot (Optional)",
  feedback_screenshot_limit: "Up to {{count}} images, max 2MB each",
  feedback_add_screenshot: "Add Screenshot",
  feedback_delete_screenshot: "Delete Screenshot",
  feedback_submit: "Submit Feedback",
  feedback_submitting: "Submitting\u2026",
  feedback_load_failed: "Failed to load",
  feedback_retry: "Retry",
  feedback_empty_title: "No submissions yet",
  feedback_empty_hint: 'Submit feedback in the "Submit Feedback" tab\nor submit data proposals from pet/skill detail pages',
  feedback_admin_note: "Admin: {{note}}",
  feedback_acting: "Processing\u2026",
  feedback_confirm_resolved: "Confirm Resolved",
  feedback_unresolved: "Unresolved",
  feedback_possible_duplicate: "May be duplicate of #{{id}}",
  timeline_filter_all: "All",
  timeline_filter_feedback: "Feedback",
  timeline_filter_proposal: "Proposals",
  feedback_env_info_hint: "Device environment info (App version, device model, OS version, network status) will be automatically attached upon submission to help developers locate issues faster",
  article_detail_title: "Article Detail",
  article_detail_deleted: "Article deleted",
  article_detail_login_title_format: "{{action}} after login",
  article_detail_login_desc_format: "Anonymous users can browse article details. {{action}} requires login.",
  article_detail_go_login: "Go Login",
  article_detail_cancel: "Cancel",
  article_detail_block_title: "Add to Blacklist",
  article_detail_block_desc_format: "After blocking {{name}}, their lineups will no longer appear in the plaza.\n\nAre you sure you want to block this user?",
  article_detail_block_confirm: "Confirm Block",
  article_detail_block_cancel: "Cancel",
  article_detail_delete_comment_title: "Delete Comment",
  article_detail_delete_comment_desc: "Are you sure you want to delete this comment?",
  article_detail_delete_comment_confirm: "Delete",
  article_detail_delete_comment_cancel: "Cancel",
  article_detail_back: "Back",
  article_detail_edit: "Edit",
  article_detail_delete: "Delete",
  article_detail_like: "Like",
  article_detail_share_default_title: "Loy Showdown Article",
  article_detail_share_text_format: "\u201C{{title}}\u201D",
  article_detail_share_chooser: "Share Article",
  article_detail_share: "Share",
  article_detail_load_failed: "Failed to load",
  article_detail_retry: "Retry",
  article_detail_unknown_author: "Unknown Author",
  article_detail_comments_format: "Comments ({{count}})",
  article_detail_stat_views: "Views",
  article_detail_stat_likes: "Likes",
  article_detail_stat_comments: "Comments",
  article_detail_stat_shares: "Shares",
  article_detail_delete_article_title: "Delete Article",
  article_detail_delete_article_desc: "Once deleted, the article cannot be recovered. Comments will also be deleted.\n\nAre you sure you want to delete this article?",
  article_detail_delete_article_confirm: "Confirm Delete",
  article_detail_delete_article_cancel: "Cancel",
  article_edit_title_new: "Write Article",
  article_edit_title_edit: "Edit Article",
  article_edit_label_title: "Title",
  article_edit_placeholder_title: "Enter article title",
  article_edit_label_category: "Category",
  article_edit_category_guide: "Guide",
  article_edit_category_column: "Column",
  article_edit_label_summary: "Summary (Optional)",
  article_edit_placeholder_summary: "Brief description of article content. Leave empty to auto-generate from body.",
  article_edit_label_tags: "Tags",
  article_edit_placeholder_tag_input: "Enter tag then press Enter to add, e.g.: battle",
  article_edit_add_tag: "Add Tag",
  article_edit_remove_tag_format: "Remove tag {{tag}}",
  article_edit_label_content: "Body Content",
  article_edit_word_count_format: "{{count}} characters written",
  article_edit_placeholder_content: "Body (supports Markdown syntax)",
  article_edit_save_draft: "Save Draft",
  article_edit_publish: "Publish",
  article_edit_coin_reward_format: "{{base}}, publish reward +{{amount}} Loy Coins",
  article_edit_publish_success: "Published",
  article_edit_draft_saved: "Draft saved",
  article_edit_publish_failed: "Publish failed",
  article_edit_err_title_required: "Enter a title",
  article_edit_err_draft_title_required: "A draft needs at least a title",
  article_edit_err_content_required: "Body content is required to publish",
  user_profile_title_own: "My Profile",
  user_profile_title_others: "User Profile",
  user_profile_back: "Back",
  user_profile_retry: "Retry",
  user_profile_tab_load_failed: "Failed to load, please try again later",
  user_profile_operation_failed: "Operation failed, please login and try again",
  user_profile_unknown_user: "Unknown User",
  user_profile_tab_pets: "Jinies",
  user_profile_tab_lineups: "Lineups",
  user_profile_tab_articles: "Articles",
  user_profile_edit_profile: "Edit Profile",
  user_profile_following: "Following",
  user_profile_follow: "Follow",
  user_profile_stat_fans: "Fans",
  user_profile_stat_following: "Following",
  user_profile_stat_likes: "Likes",
  user_profile_pets_empty: "No jini training submissions yet",
  user_profile_lineups_empty_own: "No lineups shared yet",
  user_profile_lineups_empty_others: "This user hasn't shared any lineups",
  user_profile_articles_empty: "No articles yet",
  user_profile_articles_empty_desc: "This user hasn't published any articles",
  user_profile_block: "Block",
  user_profile_unblock: "Unblock",
  user_profile_block_confirm: "Block this user? They will no longer be able to interact with you",
  user_profile_unblock_confirm: "Unblock this user?",
  user_profile_block_done: "Blocked",
  user_profile_unblock_done: "Unblocked",
  user_profile_article_no_title: "Untitled Article",
  user_profile_donor: "LS",
  user_profile_donor_gold: "LS\xB7Gold",
  article_title: "Articles",
  article_category_all: "All",
  article_category_guide: "Guides",
  article_category_column: "Columns",
  article_search_placeholder: "Search article titles, summaries, tags\u2026",
  article_write: "Write Article",
  article_clear_search: "Clear Search",
  article_load_failed: "Failed to load",
  article_retry: "Retry",
  article_empty: "No articles yet",
  article_empty_no_match: "No matching articles, try adjusting filters",
  article_empty_no_published: "No articles published yet, write the first one",
  article_clear_filters: "Clear Filters",
  article_tag_indicator: "Tag: #{{tag}}",
  article_clear_tag: "Clear Tag Filter",
  article_no_title: "Untitled",
  article_anonymous: "Anonymous",
  article_like: "Like",
  article_dislike: "Dislike",
  article_comment: "Comment",
  article_view: "Views",
  anti_harass_title: "Anti-Harassment & Interaction Settings",
  anti_harass_section_short_term: "Short-Term Protection",
  anti_harass_one_click_title: "One-Click Anti-Harassment",
  anti_harass_one_click_desc: "When enabled, only receive DMs, comments, and mentions from selected groups",
  anti_harass_duration_label: "Protection Duration",
  anti_harass_duration_7d: "7 Days",
  anti_harass_duration_30d: "30 Days",
  anti_harass_duration_permanent: "Permanent",
  anti_harass_audience_label: "Protected Audience",
  anti_harass_expiry_format: "Expires: {{time}}",
  anti_harass_permanently_valid: "Permanently valid",
  anti_harass_section_long_term: "Long-Term Protection",
  anti_harass_who_comment: "Who Can Comment",
  anti_harass_who_comment_desc: "Control who can comment on your lineups and articles",
  anti_harass_who_message: "Who Can Message",
  anti_harass_who_message_desc: "Control who can send you DMs",
  anti_harass_audience_all: "Everyone",
  anti_harass_audience_following: "People you follow",
  anti_harass_audience_mutual: "Mutual followers",
  anti_harass_audience_none: "Receive none",
  anti_harass_section_blacklist: "Blacklist Management",
  anti_harass_no_blocked_users: "No blocked users",
  anti_harass_blocked_time: "Blocked since: {{time}}",
  anti_harass_unblock_title: "Unblock User",
  anti_harass_unblock_message: "Are you sure you want to unblock \u201C{{name}}\u201D? They will be able to contact you again.",
  anti_harass_unblock_confirm: "Are you sure you want to unblock this user? They will be able to interact with you again.",
  anti_harass_unblock_button: "Unblock",
  anti_harass_scope_option_all: "Everyone",
  anti_harass_scope_option_following: "People you follow",
  anti_harass_scope_option_mutual: "Mutual followers",
  anti_harass_scope_option_none: "Receive none",
  anti_harass_duration_option_30d: "30 days",
  anti_harass_duration_option_permanent: "Permanent",
  match_report_retry_limit: "Retry limit ({{count}}) reached",
  msg_settings_title: "Message Settings",
  msg_settings_back: "Back",
  msg_settings_scope_all: "Everyone",
  msg_settings_scope_following: "People you follow",
  msg_settings_scope_none: "Receive no message notifications",
  msg_settings_follower_on: "Receive notifications",
  msg_settings_follower_never: "Never",
  msg_settings_section_notify_scope: "Notification Scope",
  msg_settings_scope_reply: "Replies & @Mentions",
  msg_settings_scope_reply_subtitle: "Receive replies and @mentions from whom",
  msg_settings_scope_like: "Likes Received",
  msg_settings_scope_like_subtitle: "Receive like notifications from whom",
  msg_settings_section_follower: "New Followers",
  msg_settings_scope_follower: "New follower notification",
  msg_settings_scope_follower_subtitle: "Whether to receive new follower notifications",
  msg_settings_section_other: "Other Notifications",
  msg_settings_official_title: "Official Messages",
  msg_settings_official_subtitle: "Receive system notifications and official announcements",
  msg_settings_stranger_title: "Stranger Messages",
  msg_settings_stranger_subtitle: "Receive private messages from non-followed users",
  msg_settings_badge_title: "Home Badge",
  msg_settings_badge_subtitle: "Show unread message count badge on home screen",
  msg_settings_smart_title: "Smart Filtering",
  msg_settings_smart_subtitle: "Auto-block suspected harassing messages",
  msg_settings_section_block_words: "Blocked Words",
  msg_settings_block_words_title: "Blocked Words List",
  msg_settings_block_words_subtitle: "Messages containing these words won\\'t trigger notifications",
  msg_settings_block_words_placeholder: "Enter blocked word",
  msg_settings_block_words_add: "Add Blocked Word",
  msg_settings_block_words_delete_format: "Delete block word {{word}}",
  proposal_my_proposals: "My Proposals",
  proposal_status_all: "All",
  proposal_status_pending: "Pending Review",
  proposal_status_approved: "Approved",
  proposal_status_rejected: "Rejected",
  proposal_status_applied: "Applied",
  proposal_status_withdrawn: "Withdrawn",
  proposal_load_failed: "Failed to load",
  proposal_list_load_failed: "Failed to load proposals. Please try again later.",
  proposal_unknown_error: "Unknown error",
  proposal_empty: "No proposals yet",
  proposal_empty_filtered: "No proposals in this status",
  proposal_empty_hint: 'Tap the \\"Feedback\\" button on the skill detail page to submit data suggestions',
  proposal_withdraw_title: "Withdraw Proposal",
  proposal_withdraw_message: "Are you sure you want to withdraw proposal #{{id}}? This cannot be undone.",
  proposal_withdraw_confirm: "Withdraw",
  proposal_withdraw_button: "Withdraw Proposal",
  proposal_withdrawing: "Withdrawing\u2026",
  proposal_expand: "Expand",
  proposal_collapse: "Collapse",
  proposal_label_target: "Target",
  proposal_label_pack: "Data Pack",
  proposal_label_changes: "Changes",
  proposal_changes_count_format: "{{count}} fields",
  proposal_detail_field_changes: "Field Changes",
  proposal_detail_reason: "Proposal Reason",
  proposal_detail_source: "Source Reference",
  proposal_detail_review: "Review Info",
  proposal_label_reviewer: "Reviewer",
  proposal_label_review_time: "Review Time",
  proposal_label_review_note: "Review Note",
  proposal_detail_applied: "Application Info",
  proposal_label_apply_time: "Applied Time",
  proposal_label_release_id: "Release ID",
  proposal_empty_value: "(Empty)",
  proposal_submit_title: "Submit Data Suggestion",
  proposal_submit_target_title: "Proposal Target",
  proposal_submit_target_no_name: "No target specified",
  proposal_submit_target_id_format: "{{kind}} \xB7 Target ID: {{id}}",
  proposal_submit_target_id_dash: "{{kind}} \xB7 Target ID: \u2014",
  proposal_submit_pack_family: "Data Pack Family",
  proposal_submit_pack_version: "Data Pack Version",
  proposal_submit_pack_not_ready_title: "Data Pack Not Ready",
  proposal_submit_pack_not_ready_desc: "Current data pack does not support proposal submission (missing pack family/version info). Please upgrade to schema 4.0 data pack.",
  proposal_submit_field_change_title: "Field Changes *",
  proposal_submit_field_change_hint: "Select the field to modify from the dropdown. The original value auto-fills; enter the new value.",
  proposal_submit_field_header: "Field",
  proposal_submit_old_value_header: "Original Value",
  proposal_submit_new_value_header: "New Value",
  proposal_submit_add_field: "Add Field",
  proposal_submit_reason_title: "Proposal Reason *",
  proposal_submit_reason_placeholder: "Please describe the modification reason in detail\u2026",
  proposal_submit_source_ref_title: "Source Reference *",
  proposal_submit_submit: "Submit Proposal",
  proposal_submit_submitting: "Submitting\u2026",
  proposal_submit_select_field: "Select Field",
  proposal_submit_new_value_placeholder: "New value",
  proposal_submit_delete_row: "Delete this row",
  proposal_submit_field_type: "Class",
  proposal_submit_field_category: "Category",
  proposal_submit_field_power: "Power Value",
  proposal_submit_field_max_hits: "Max Hits",
  proposal_submit_field_priority: "Priority Level",
  proposal_submit_field_cost: "Base Cost",
  proposal_submit_field_transmission: "Transmission Value",
  proposal_submit_field_description: "Skill Description",
  proposal_submit_field_defense_damage_reduction: "Damage Reduction Ratio",
  proposal_submit_field_counter_type: "Counter Class",
  proposal_submit_field_counter_damage_multiplier: "Counter Damage Multiplier",
  proposal_submit_skill_initial: "Sk",
  invitation_title: "Invite Friends",
  invitation_my_code: "My Invite Code",
  invitation_load_error: "Failed to load. Check your network and try again.",
  invitation_no_code_hint: "You don\\'t have an invite code yet. Tap the button below to generate one.",
  invitation_generate_code: "Generate My Invite Code",
  invitation_copied: "Copied",
  invitation_copy_code: "Copy Invite Code",
  invitation_share_link: "Share Invite Link",
  invitation_share_desc: "Share your invite code with friends. Both of you receive 1,000 Loy Coins when the code is redeemed.",
  invitation_redeem_title: "Enter Invite Code",
  invitation_redeemed: "Invite code already redeemed",
  invitation_reward_received: "Reward has been credited to your account",
  invitation_current_coins: "Current Loy Coins: {{coins}}",
  invitation_current_coins_value: "Current Loy Coins: {{coins}}",
  invitation_input_placeholder: "Enter invite code",
  invitation_submit_redeem: "Submit & Claim 1,000 Loy Coins",
  invitation_redeem_once_hint: "Each user can only redeem one invite code. This cannot be changed after redemption.",
  invitation_records_title: "My Invitation Records",
  invitation_records_load_error: "Failed to load records. Please try again later.",
  invitation_no_records: "No one has used your invite code yet",
  invitation_share_count: "Share invite code with friends. Invited: {{count}}",
  invitation_total_invited: "Total invited: {{count}}",
  invitation_total_invited_one: "Total invited: {{count}}",
  invitation_total_invited_other: "Total invited: {{count}}",
  invitation_rules_title: "Event Rules",
  invitation_rule_1: "1. Each user has a unique invite code that can be shared unlimited times.",
  invitation_rule_2: "2. When a new user redeems an invite code, both the inviter and invitee receive 1,000 Loy Coins.",
  invitation_rule_3: "3. Each user can only redeem one invite code. This cannot be changed after redemption.",
  invitation_rule_4: "4. You cannot redeem your own invite code.",
  invitation_share_intent_text: "Join me on Loy Showdown Platform! My invite code: {{code}}",
  loading_failed: "Failed to load",
  load_more: "Load more\u2026",
  list_footer_count: "Total {{count}} {{unit}}",
  count_suffix: "items",
  collapse: "Collapse",
  expand: "Expand",
  source_type_lineup: "Lineup",
  source_type_pet_build: "Jini Build",
  source_type_article: "Article",
  source_type_comment: "Comment",
  source_type_user: "User",
  source_type_other: "Content",
  msg_center_title: "Messages",
  msg_center_clear_reminders: "Clear Message Reminders",
  msg_center_more: "More",
  msg_center_settings: "Message Settings",
  msg_center_contacts: "Contacts",
  msg_center_anti_harass: "Anti-Harassment & Interaction Settings",
  msg_center_reply_mention: "Replies & @Mentions",
  msg_center_likes_received: "Likes Received",
  msg_center_new_followers: "New Followers",
  msg_center_clear_confirm_text: "Mark all messages as read?",
  msg_center_official: "Official Messages",
  msg_center_official_subtitle: "System notifications & official announcements",
  msg_center_private_msg: "Private Messages",
  msg_center_private_msg_subtitle: "One-on-one conversations with other players",
  official_msg_title: "Official Messages",
  official_msg_empty: "No messages",
  official_msg_empty_subtitle: "System notifications will appear here",
  official_msg_count_suffix: "messages",
  official_msg_type_announcement: "System Announcement",
  official_msg_type_system: "System Update",
  official_msg_type_event: "Event Notification",
  official_msg_type_other: "Policy Change",
  reply_mention_title: "Replies & @Mentions",
  reply_mention_notification_settings: "Notification Settings",
  reply_mention_filter_all: "All",
  reply_mention_filter_mention: "@Me only",
  reply_mention_empty: "No replies or mentions yet",
  reply_mention_unknown_user: "Unknown user",
  likes_received_title: "Likes Received",
  likes_received_notification_settings: "Notification Settings",
  likes_received_empty: "No likes yet",
  likes_received_count_format: "{{count}} likes",
  likes_received_count_format_one: "{{count}} like",
  likes_received_count_format_other: "{{count}} likes",
  likes_received_unknown_content: "Unknown content",
  contacts_title: "Contacts",
  contacts_cancel_search: "Cancel Search",
  contacts_search_placeholder: "Search username",
  contacts_clear: "Clear",
  contacts_followed_at: "Followed on {{date}}",
  contacts_send_message: "Send Message",
  contacts_login_title: "Login to view contacts",
  contacts_search_empty: "No matching contacts found",
  contacts_no_following: "No followed users",
  announcement_title: "Update Announcements",
  announcement_unknown_error: "Unknown error",
  announcement_empty: "No announcements yet",
  announcement_empty_subtitle: "New announcements will appear here when published",
  announcement_footer_count: "Total {{count}} announcements",
  announcement_footer_count_one: "Total {{count}} announcement",
  announcement_footer_count_other: "Total {{count}} announcements",
  announcement_view_detail: "View Details",
  announcement_level_important: "Important",
  announcement_category_system: "System",
  announcement_category_update: "Update",
  announcement_category_event: "Event",
  announcement_category_maintenance: "Maintenance",
  announcement_expand: "Expand",
  announcement_collapse: "Collapse",
  announcement_load_more: "Load More",
  announcement_load_failed: "Failed to load: {{message}}",
  share_crop_title: "Select Background Area",
  new_followers_title: "New Followers",
  new_followers_notification_settings: "Notification Settings",
  new_followers_empty: "No new followers",
  new_followers_mutual: "Mutual",
  new_followers_follow_back: "Follow Back",
  new_followers_followed: "Followed",
  new_followers_follow_failed: "Failed to follow",
  new_followers_unknown_user: "Unknown user",
  comment_title: "Comment Details",
  comment_replying_to: "Replying to @{{name}}",
  comment_cancel_reply: "Cancel Reply",
  comment_reply_hint: "Reply @{{name}}\u2026",
  comment_input_hint: "Write a comment\u2026",
  comment_send: "Send",
  bug_report_title: "Report a Bug",
  bug_report_description: "Description",
  bug_report_placeholder: "Describe the issue (e.g. skill XX deals abnormal damage under specific conditions)",
  bug_report_submitting: "Submitting\u2026",
  bug_report_submit: "Submit",
  bug_report_success: "Submitted. We will look into the issue as soon as possible. Thanks for your feedback!",
  bug_report_failure: "Submission failed",
  follow_list_title: "Follow List",
  follow_list_tab_followers: "Followers",
  follow_list_tab_following: "Following",
  follow_list_empty_followers: "No followers yet",
  follow_list_empty_following: "Not following anyone yet",
  follow_list_load_failed: "Failed to load list, please try again later",
  follow_list_hidden_followers: "This user's followers list is hidden",
  follow_list_hidden_following: "This user's following list is hidden",
  follow_list_load_more: "Load more",
  splash_app_name: "Loy Showdown Platform",
  splash_title: "Loy Showdown \xB7 Battle Platform",
  splash_slogan: "The most professional third-party Roco Kingdom PVP tool",
  chat_settings_title: "Chat Settings",
  chat_settings_unknown_user: "Unknown User",
  chat_settings_clear_chat: "Clear Chat History",
  chat_settings_clear_chat_message: "This will remove the conversation from your list. The other party won\\'t be affected. Clear?",
  chat_settings_clear: "Clear",
  chat_settings_clear_chat_desc: "Remove this conversation. The other party won\\'t be affected.",
  chat_settings_block: "Block User",
  chat_settings_block_desc: "You will no longer receive messages from this user",
  chat_settings_conv_missing: "Conversation not found or deleted",
  chat_settings_block_coming_soon: "Block feature coming soon",
  chat_settings_pin: "Pin Conversation",
  chat_settings_pin_desc: "Pinned conversations appear at the top of the list",
  chat_settings_block_confirm: "You will no longer receive messages from this user. You can unblock them in anti-harassment settings. Block?",
  chat_settings_block_ok: "Block",
  chat_settings_block_success: "Blocked",
  chat_settings_block_failed: "Failed to block, please try again later",
  conversation_me_prefix_format: "Me: {{preview}}",
  conversation_op_failed: "Operation failed, please try again later",
  conversation_deleted: "Conversation deleted",
  conversation_delete_failed: "Failed to delete, please try again later",
  conversation_list_load_failed: "Failed to load conversations",
  conversation_start_failed: "Failed to start conversation",
  conversation_title: "Private Messages",
  conversation_cd_back: "Back",
  conversation_cd_new_message: "New Message",
  conversation_start_title: "Start a Conversation",
  conversation_peer_id_label: "Recipient Account ID",
  conversation_peer_id_placeholder: "Enter recipient\\'s account ID",
  conversation_confirm: "OK",
  conversation_cancel: "Cancel",
  conversation_unpin: "Unpin",
  conversation_pin: "Pin Conversation",
  conversation_delete: "Delete Conversation",
  conversation_delete_message_format: "This will remove the conversation with \u201C{{name}}\u201D from your list. The other party will not be affected. Delete?",
  conversation_delete_confirm: "Delete",
  conversation_empty_title: "No messages yet",
  conversation_empty_hint: "Tap the top-right button to start a conversation",
  conversation_login_title: "Login to use private messages",
  conversation_login_subtitle: "One-on-one chat with other players",
  conversation_login_button: "Go Login",
  conversation_load_more: "Load more\u2026",
  conversation_time_just_now: "Just now",
  conversation_time_minutes_ago_format: "{{minutes}} minutes ago",
  conversation_time_yesterday: "Yesterday",
  home_tool_battle_assistant_web: "Battle Assistant (Web)",
  home_tool_battle_assistant_web_desc: "Select lineups for both sides, experience AI move suggestions",
  home_tool_battle_assistant_web_subtitle: "20k self-play training model uploaded (iteration 1/5)",
  home_tool_battle_assistant_mobile: "Battle Assistant (Mobile)",
  home_tool_battle_assistant_mobile_desc: "Download APP",
  home_tool_battle_assistant_mobile_subtitle: "Floating overlay, manual/auto recognition \u2014 client in development...",
  home_tool_self_battle: "Self Combat",
  home_tool_self_battle_desc: "Control both sides in simulated battles (local engine)",
  home_tool_leaderboard: "Leaderboard",
  home_tool_leaderboard_desc: "Rating ranking",
  home_mode_ai_battle: "AI Battle",
  home_mode_online_match: "Online Match",
  home_mode_custom_room: "Custom Room",
  home_mode_doubles66_soon: "66 Doubles (Coming Soon)",
  home_mode_label: "Battle Mode",
  home_start_match: "Start Matching",
  home_current_lineup: "Current Lineup",
  home_switch_team: "Switch",
  home_select_team: "Select Battle Team",
  home_no_team: "No teams yet. Create a full team in the Party page first.",
  home_team_count_format: "{{name}} ({{count}}/6 jinies)",
  home_team_count_format_one: "{{name}} ({{count}}/6 jinies)",
  home_team_count_format_other: "{{name}} ({{count}}/6 jinies)",
  home_subtitle: "Roco Kingdom PVP battle tool. Online matching, AI battles, data search, lineup management \u2014 all in one place.",
  home_engine_note: "Local engine instant match \xB7 Data updated daily",
  home_battle_panel: "Online Battle",
  home_tools_panel: "Tools & Assistants",
  home_articles_heading: "Articles",
  home_articles_view_all: "View All \u203A",
  home_articles_empty: "No articles published yet",
  home_article_guide: "Guide",
  home_article_column: "Column",
  home_article_no_summary: "No summary",
  home_notice_web_version: "The web version offers core features including Jini Dex, skills, and class charts. Floating assistant and screenshot recognition require the native app.",
  home_native_limit_title: "Native Feature Limitation",
  home_native_limit_desc: "Live battles, floating overlay, and screenshot recognition require native support. The web version only supports lineup and speed line analysis. Download the app for full features.",
  home_cancel: "Cancel",
  home_download_now: "Download Now",
  party_title: "Party",
  profile_not_logged_in: "Not logged in",
  profile_role_format: "Role: {{role}}",
  profile_rating_format: "Rating {{rating}}",
  profile_not_ranked: "Not ranked",
  profile_email_not_bound: "Unbound",
  profile_night_mode: "Night Mode",
  profile_day_mode: "Day Mode",
  profile_about_version: "Loy Showdown \xB7 Battle Platform v0.1.0",
  profile_feedback: "Feedback",
  profile_feedback_desc: "Submit suggestions and issues",
  profile_back_to_home: "Back to Home",
  profile_email_bind_planned: "Email binding coming soon",
  profile_feedback_planned: "Feedback feature coming soon",
  settings_updates: "Update",
  settings_check_web_update: "Check App Update",
  settings_checking: "Checking\u2026",
  settings_check_web_desc: "Manually check Web version update (version probe)",
  settings_community_proposals: "Community Proposals",
  settings_proposal_center: "Proposal Center",
  settings_proposal_desc_login: "Submit suggestions / Vote / View progress",
  settings_proposal_desc_no_login: "Login to browse and submit proposals",
  settings_account_security: "Account Security",
  settings_current_email: "Current email: {{email}}",
  settings_email_not_set: "Not set",
  settings_email_bind_hint: "Email binding is used for password recovery; changing requires a new email verification code (valid for 5 minutes, single use).",
  settings_email_placeholder: "Enter new email",
  settings_send_code: "Send Code",
  settings_resend_format: "Resend ({{seconds}}s)",
  settings_sending: "Sending\u2026",
  settings_code_placeholder: "6-digit code",
  settings_bind: "Bind",
  settings_binding: "Binding\u2026",
  settings_email_invalid: "Please enter a valid email",
  settings_code_sent: "Verification code sent to this email",
  settings_fill_email_and_code: "Please fill in new email and verification code",
  settings_bind_success: "Email bound successfully",
  settings_code_invalid: "Invalid or expired verification code",
  settings_email_taken: "This email is already linked to another account",
  settings_bind_failed: "Binding failed, please try again later",
  settings_email_change_hint: "Changing your email requires verifying your current password and a code sent to the new email (valid for 5 minutes, single use).",
  settings_current_password_placeholder: "Enter current password to verify",
  settings_fill_current_password: "Please enter your current password",
  settings_change: "Change",
  settings_changing: "Changing\u2026",
  settings_change_success: "Email changed successfully",
  settings_change_invalid: "Current password or code is incorrect",
  settings_change_failed: "Failed to change email, please try again later",
  settings_email_taken_error: "This email is already linked to another account",
  settings_rate_limited: "Too many requests, please wait 60 seconds",
  settings_daily_limit: "Daily limit reached, please try again tomorrow",
  settings_mail_unavailable: "Mail service unavailable, please try again later",
  settings_invalid_email: "Invalid email format",
  settings_code_send_failed: "Failed to send code, please try again later",
  settings_privacy_save_failed: "Failed to save privacy settings, please try again later",
  settings_privacy_updated: "Privacy settings updated",
  settings_dev_latest: "Dev mode: Already up to date",
  settings_update_check_failed_connect: "Check update failed: cannot reach version service",
  settings_new_version_format: "New version {{version}} found, refreshing\u2026",
  settings_already_latest_format: "Already up to date ({{buildId}})",
  settings_update_check_failed: "Failed to check for updates",
  settings_cache_cleared: "Cache cleared",
  settings_cache_usage_format: "Cache usage: {{size}}",
  settings_cache_empty: "Cache is empty",
  settings_cache_unknown: "Cache size unknown",
  settings_cache_freed_format: "Freed {{size}} of cache",
  settings_cache_up_to_date: "Cache is already up to date",
  settings_cache_clean_failed: "Cleanup failed: {{message}}",
  settings_cleaning: "Cleaning\u2026",
  settings_clean_cache_desc: "Clear local temporary data (keep login & theme)",
  win_settings_theme_current: "Active: {{mode}}",
  win_settings_check_update_desc: "Checks the server-side minimum version requirement (version gate)",
  win_settings_check_update_done: "Current version {{version}} meets the server version requirement",
  win_settings_check_update_required: "Current version {{local}} is below the server-required minimum {{min}}. Please download the new version from the official site",
  win_settings_check_update_no_gateway: "No server configured; unable to check for updates",
  win_settings_check_update_failed: "Version check failed: {{message}}",
  win_settings_clean_cache_action: "Clean",
  win_assistant_group: "Floating Battle Assistant",
  win_assistant_process_name: "Target process name",
  win_assistant_process_name_desc: "The floating assistant locates the game window by this process name",
  win_assistant_process_name_saved: "Target process name saved: {{name}}",
  win_assistant_hotkeys: "Capture / Record hotkeys",
  win_assistant_hotkeys_pending: "Available once the floating window ships",
  settings_feedback_desc: "Submit issues and suggestions, attach screenshots (recognition in development)",
  settings_support_thanks: "Thanks for your support",
  settings_about_web: "Loy Showdown \xB7 Battle Platform (Web)",
  settings_light_mode: "Day Mode",
  settings_dark_mode: "Night Mode",
  search_clear: "Clear",
  type_name_normal: "Normal",
  type_name_grass: "Grass",
  type_name_fire: "Fire",
  type_name_water: "Water",
  type_name_light: "Light",
  type_name_ground: "Ground",
  type_name_ice: "Ice",
  type_name_dragon: "Dragon",
  type_name_electric: "Electric",
  type_name_poison: "Poison",
  type_name_bug: "Bug",
  type_name_fighting: "Fighting",
  type_name_flying: "Flying",
  type_name_cute: "Cute",
  type_name_ghost: "Ghost",
  type_name_dark: "Dark",
  type_name_machine: "Machine",
  type_name_phantom: "Phantom",
  pet_list_adjust_hint_multi: "Try adjusting search keywords or filters",
  pet_list_adjust_hint_single: "Please adjust search keywords or filters",
  home_search_global: "Search jinies / skills / terms",
  home_search_team: "Search teams (containing a jini)",
  speed_search_hint: "Search jini name\u2026",
  build_search_hint: "Search pet / form / nature / bloodline / description",
  skill_search_hint: "Search skill name or description, press Enter to search\u2026",
  battle_detail_title: "Battle Detail",
  battle_detail_not_found: "Battle record not found",
  battle_detail_deleted_hint: "This battle record may have been deleted",
  battle_detail_back_to_list: "Back to battle list",
  battle_result_win: "Victory",
  battle_result_draw: "Draw",
  battle_result_lose: "Defeat",
  battle_team_self: "Our Team",
  battle_team_enemy: "Enemy Team",
  battle_turns_label: "Turns",
  battle_end_reason_label: "End reason",
  battle_match_source_label: "Match source",
  battle_turn_n: "Turn {{count}}",
  battle_turn_n_one: "Turn {{count}}",
  battle_turn_n_other: "Turn {{count}}",
  battle_no_replay: "No replay data for this battle",
  battle_no_replay_hint: "(Early battle or local simulation without turn data)",
  battle_end_reason_lives_depleted: "Lives depleted",
  battle_end_reason_forfeit: "Forfeit",
  battle_end_reason_disconnect_timeout: "Disconnected (timeout loss)",
  battle_end_reason_disconnect: "Disconnected (loss)",
  battle_end_reason_all_fainted: "All jinies fainted",
  battle_end_reason_max_turns: "Max turns reached",
  battle_match_type_pvp_ai: "Online AI Battle",
  battle_match_type_pvp_ai_local: "Local AI Battle",
  battle_match_type_pvp_human: "Online Battle",
  battle_match_type_assistant_sim: "AI Assistant Battle",
  battle_match_type_manual_record: "Manual Record",
  battle_match_type_local_sim: "Local Simulation",
  pet_detail_tab_profile: "Profile",
  pet_detail_tab_skills: "Skills",
  pet_detail_tab_data: "Data",
  pet_detail_tab_config: "Config",
  pet_detail_stat_hp: "HP",
  pet_detail_stat_magic_attack: "SpA",
  pet_detail_stat_magic_defense: "SpD",
  pet_detail_stat_speed: "Speed",
  pet_detail_stat_defense: "Def",
  pet_detail_stat_attack: "Atk",
  pet_detail_feedback: "Feedback",
  pet_detail_version_adjust: "Balance",
  version_adjust_filtering: 'Showing adjustments for "{{name}}" only',
  version_adjust_show_all: "Show all",
  version_adjust_load_failed: "Load failed",
  version_adjust_empty_title: "No version adjustments yet",
  version_adjust_empty_subtitle: "New pet balance adjustments will appear here after version updates",
  pet_detail_trait: "Trait",
  pet_detail_effectiveness: "Class Matchups",
  pet_detail_pet_compare: "Compare",
  pet_detail_basic_info: "Basic Info",
  pet_detail_height: "Height",
  pet_detail_weight: "Weight",
  pet_detail_star_value: "Star Value",
  pet_detail_locoins: "Coins",
  pet_detail_unknown: "Unknown",
  pet_detail_ad: "Ad",
  pet_detail_ad_placeholder: "Ad Space (Placeholder)",
  pet_detail_evolution_chain: "Evolution Chain",
  pet_detail_comments: "Comments",
  pet_detail_no_matchup_data: "Analyzing matchup data\u2026",
  pet_detail_matchup_description: "Check / Counter determined by joint attack theory.",
  pet_detail_weakness_count: "Weaknesses",
  pet_detail_no_predators: "No predators",
  pet_detail_advantage_count: "Advantages",
  pet_detail_no_prey: "No prey",
  pet_detail_matchup_expand_all: "Show all ({{count}})",
  pet_detail_matchup_expand_all_one: "Show all ({{count}})",
  pet_detail_matchup_expand_all_other: "Show all ({{count}})",
  pet_detail_neutral_count: "{{count}} neutral matchups (collapsed by default)",
  pet_detail_realtime_winrate: "Real Battle Win Rate",
  pet_detail_login_required: "Login to view this jini's real battle matchup win rates",
  pet_detail_winrate_loading: "Loading win rate data\u2026",
  pet_detail_no_winrate_data: "Insufficient matchup data (not enough samples or this jini has no battle records).",
  pet_detail_ideal: "Ideal",
  pet_detail_real: "Real",
  pet_detail_mode_ideal_desc: "Ideal: max IVs + optimal nature (Atk/SpA +20%), defender optimal resistance nature, Lv.60, skill pool is base+stone attack skills, no bloodline/trait modifiers.",
  pet_detail_mode_real_desc: "Real: your saved build for this pet vs server common builds (aggregated from shared lineups, generic template as fallback); the top 10 matchups are refined by a 3-turn engine simulation. Falls back to ideal when signed out or data is unavailable.",
  pet_detail_real_unavailable: "Real mode unavailable (not signed in, or server data unavailable) \u2014 showing ideal values.",
  pet_detail_weakness_4x: "Weakness (4x)",
  pet_detail_weakness_3x: "Weakness (3x)",
  pet_detail_weakness_2x: "Weakness (2x)",
  pet_detail_resist_0_5x: "Resistance (0.5x)",
  pet_detail_resist_0_25x: "Resistance (0.25x)",
  pet_detail_immune_0x: "Immune (0x)",
  pet_detail_no_effectiveness: "No special class matchups",
  pet_detail_effective_bst: "Effective BST",
  pet_detail_bst_sum: "BST Total",
  pet_detail_pool_all: "All",
  pet_detail_pool_base: "Base Skills",
  pet_detail_pool_stone: "Stone Skills",
  pet_detail_pool_blood: "Bloodline Skills",
  pet_detail_no_skill_data: "No skill data available",
  pet_detail_close: "Close",
  pet_detail_click_detail: "Tap the skill card again for full details",
  pet_detail_skill_pool: "Skill Pool",
  pet_detail_power: "Power",
  pet_detail_cost: "Cost",
  pet_detail_first_strike: "Priority+",
  pet_detail_second_strike: "Priority-",
  pet_detail_leader_chip_label: "Leader \xB7 {{name}}",
  pet_detail_matchup_our_best_skill: "Our best skill",
  pet_detail_matchup_their_best_skill: "Their best skill",
  pet_detail_matchup_damage: "Damage",
  pet_detail_matchup_damage_value: "{{damage}} ({{percent}}%)",
  pet_detail_matchup_ko_required: "KO required",
  pet_detail_matchup_ko_hits_value: "{{hits}} hits",
  pet_detail_matchup_cannot_kill: "Cannot KO",
  pet_detail_matchup_our_speed: "Our speed",
  pet_detail_matchup_their_speed: "Their speed",
  pet_detail_matchup_speed_tie: "Priority-/tie",
  pet_detail_matchup_switch_in_tank: "After tanking one hit",
  pet_detail_matchup_survive_state: "HP {{hp}}% ({{state}})",
  pet_detail_alive: "Survives",
  pet_detail_fainted: "Fainted",
  pet_detail_lineup: "Lineup",
  pet_detail_training: "Build",
  pet_detail_training_todo: "Build config (user-shared / battle extraction) server API pending [TODO-API].",
  pet_detail_lineup_todo: "Lineups containing this jini (user-shared / battle records) server API pending [TODO-API].",
  skill_list_count_format: "{{filtered}} / {{total}} skills",
  skill_list_search_placeholder: "Search skill name or description, press Enter to search\u2026",
  skill_list_sort_id: "ID",
  skill_list_sort_name: "Name",
  skill_list_sort_power: "Power",
  skill_list_sort_cost: "Cost",
  skill_list_sort_asc: "Ascending",
  skill_list_sort_desc: "Descending",
  skill_list_all_types: "All Classes",
  skill_list_all_categories: "All Categories",
  skill_list_no_match: "No matching skills",
  skill_list_no_match_hint: "Please adjust search keywords or filters",
  skill_list_charge: "Charge",
  skill_list_combo: "Combo",
  skill_list_interrupt: "Interrupt",
  skill_list_energy: "Cost",
  skill_type_short_normal: "No",
  skill_type_short_fire: "Fi",
  skill_type_short_water: "Wa",
  skill_type_short_grass: "Gr",
  skill_type_short_electric: "El",
  skill_type_short_ice: "Ic",
  skill_type_short_fighting: "Fg",
  skill_type_short_poison: "Po",
  skill_type_short_ground: "Gd",
  skill_type_short_flying: "Fl",
  skill_type_short_psychic: "Ps",
  skill_type_short_bug: "Bu",
  skill_type_short_rock: "Rk",
  skill_type_short_ghost: "Gh",
  skill_type_short_dragon: "Dr",
  skill_type_short_dark: "Dk",
  skill_type_short_steel: "St",
  skill_type_short_fairy: "Fa",
  skill_list_power_short: "Power",
  skill_detail_cost: "Cost",
  skill_detail_category: "Category",
  skill_detail_element: "Class",
  skill_detail_power: "Power",
  skill_detail_effect: "Effects",
  skill_detail_defense_effect: "Defense Effect",
  skill_detail_damage_reduction: "Damage Reduction",
  skill_detail_counter_effect: "Counter Effect",
  skill_detail_counter_type: "Counter Type",
  skill_detail_counter_damage: "Counter Damage Multiplier",
  skill_detail_counter_power_bonus: "Counter Power Bonus",
  skill_detail_counter_hit_multi: "Counter Hit Multiplier",
  skill_detail_counter_hits: "Counter Hits",
  skill_detail_learners: "Jinies That Learn This Skill",
  skill_detail_learners_load_failed: "Failed to load learners",
  skill_detail_no_learners: "No jinies can learn this skill",
  skill_detail_highest_only: "Show highest stage only",
  skill_detail_not_found: "Skill not found.",
  skill_detail_back_to_dex: "Back to Skill Dex",
  type_chart_title: "Class Chart",
  type_chart_subtitle: "18 classes effectiveness relationships (\xD72 effective / \xD7\xBD resist)",
  type_chart_analysis: "Matchup Analysis",
  type_chart_analysis_hint: "Select 1-2 classes (simulate dual-class), view attack and defense matchups",
  type_chart_attack_view: "Attack View",
  type_chart_defense_view: "Defense View",
  type_chart_mark_attacker: "\u2694\uFE0F Attackers",
  type_chart_mark_defender: "\u{1F6E1}\uFE0F Defenders",
  type_chart_attack_hint: "When selected classes attack: \xD72 effective / \xD7\xBD resist",
  type_chart_defense_hint: "When opponent attacks selected classes: \xD72 effective / \xD7\xBD resist",
  type_chart_attack_title_format: "{{view}} ({{types}} \u2192 targets)",
  type_chart_defense_title_format: "{{view}} (targets \u2192 {{types}})",
  type_chart_select_first: "Please select classes above first",
  type_chart_effective: "Effective (\xD72)",
  type_chart_resist: "Resist (\xD7\xBD)",
  type_chart_attack_effective: "Super effective 2x",
  type_chart_attack_resisted: "Resisted 0.5x",
  type_chart_super_3x: "Weak to 3x",
  type_chart_super_2x: "Weak to 2x",
  type_chart_resist_half: "Resists 0.5x",
  type_chart_resist_quarter: "Resists 0.25x",
  type_chart_no_relation: "No effectiveness relationships",
  type_chart_full_table: "Full Class Chart",
  type_chart_full_hint: "Row = Attacker, Column = Defender. Click row/column headers to pin (multi-select supported).",
  type_chart_atk_def: "Atk\\Def",
  type_chart_clear_marks: "Clear marks",
  type_chart_export_png: "Export image",
  type_chart_export_success: "Type chart image exported",
  type_chart_export_fail: "Export failed: {{message}}",
  speed_line_title: "Speed Line Ranking",
  speed_line_count_format: "{{count}} families (same speed grouped)",
  speed_line_count_format_one: "{{count}} family (same speed grouped)",
  speed_line_count_format_other: "{{count}} families (same speed grouped)",
  speed_line_search_placeholder: "Search jini name...",
  speed_line_all_types: "All Classes",
  speed_line_base_speed: "Base Speed",
  speed_line_with_trait: "With Trait Bonus",
  speed_line_clear_filter: "Clear Filters",
  speed_line_mark_clear: "Mark Clear (Imprint)",
  speed_line_chart_aria: "Speed line fishbone chart",
  speed_line_mark_clear_hint: "Multi-select: All / Self / Enemy / Both (stackable)",
  speed_line_mark_basis_all: "All includes: {{names}}",
  speed_line_mark_basis: "{{label}} includes: {{names}}",
  speed_line_mark_all: "All",
  speed_line_no_match: "No matching forms found, try adjusting search or filters",
  speed_line_position_marker: "Current build position",
  speed_line_position_marker_hint: "Placed by the nature / speed IV selected in the panel",
  speed_line_tier_format: "Speed {{min}}-{{max}} \xB7 {{count}} jinies",
  speed_line_tier_format_one: "Speed {{min}}-{{max}} \xB7 {{count}} jini",
  speed_line_tier_format_other: "Speed {{min}}-{{max}} \xB7 {{count}} jinies",
  speed_line_pet_count: "{{count}} jinies",
  speed_line_pet_count_one: "{{count}} jini",
  speed_line_pet_count_other: "{{count}} jinies",
  speed_line_base: "Base",
  speed_line_none: "Any",
  speed_line_formula_tooltip: "Formula info",
  speed_line_formula_title: "Speed Formula",
  speed_line_formula_nature: "Nature: speed-boosting nature (+20%)",
  speed_line_formula_iv: "IVs: +10 speed (max base allocation, internal value 60)",
  speed_line_formula_other: "Other stats: no allocation (IV = 0)",
  speed_line_formula_heading: "Formula:",
  speed_line_formula_expr: "round(round(1.1 \xD7 base speed + 60 \xD7 0.55 + 10) \xD7 1.2) + 50",
  speed_line_formula_ranking: "Ranking: descending by speed value; forms with equal speed share one group",
  speed_line_formula_form_strategy: "Form policy: ranked per form (leader forms included); forms with different speeds are listed separately",
  speed_line_formula_highest_stage: "Highest-stage filter: keep only forms at each pet's highest evolution stage (leader forms included)",
  speed_line_formula_binning: "5-tier binning: forms split evenly into 5 tiers (High / Mid-High / Mid / Mid-Low / Low); equal speeds are never split",
  speed_line_formula_view_mode: "View mode: base speed / with trait bonus (max theoretical trait speed bonus shown)",
  speed_line_formula_ok: "Got it",
  speed_compare_title: "Speed Comparison",
  speed_compare_position_title: "Speed Position",
  speed_compare_open: "Compare with a single pet",
  speed_compare_close: "Close",
  speed_compare_nature_label: "Nature",
  speed_compare_iv_label: "Speed IVs",
  speed_compare_full_speed: "Max speed",
  speed_compare_configured_speed: "Configured speed",
  speed_compare_simulated_speed: "Simulated speed",
  speed_compare_bonus_label: "Speed bonus",
  speed_compare_bonus_flat: "Flat",
  speed_compare_bonus_percent: "Percent",
  speed_compare_bonus_decrease: "Decrease {{label}} by {{step}}",
  speed_compare_bonus_increase: "Increase {{label}} by {{step}}",
  speed_compare_bonus_invalid: "Enter an integer between {{min}} and {{max}}",
  speed_compare_rank_format: "Rank #{{rank}} of {{total}} on the max-speed line",
  speed_compare_top_percent_format: "Top {{percent}}%",
  speed_compare_side_a: "Pet A",
  speed_compare_side_b: "Pet B",
  speed_compare_search_placeholder: "Search pet name",
  speed_compare_pick_hint: "Type a pet name to search",
  speed_compare_no_result: "No matching pet",
  speed_compare_pick_both: "Select a pet on both sides to see the result",
  speed_compare_reselect: "Reselect",
  speed_compare_tie: "Equal speed",
  speed_compare_verdict: "{{name}} is faster",
  speed_compare_diff_format: "Speed difference {{diff}}",
  calculator_title: "Damage Calculator",
  calculator_level_format: "Lv.{{level}} \xB7 STAB {{sameType}}",
  calculator_stat_hp: "HP",
  calculator_stat_attack: "Atk",
  calculator_stat_magic_attack: "SpA",
  calculator_stat_defense: "Def",
  calculator_stat_magic_defense: "SpD",
  calculator_stat_speed: "Speed",
  calculator_form: "Form",
  calculator_nature: "Nature",
  calculator_no_nature: "No modifier",
  calculator_iv: "IVs (selected {{selected}} / {{max}})",
  calculator_iv_hint: "Tap a value to select; tap again to cancel. Up to 3 at once.",
  calculator_iv_max_reached: "At most 3 IVs can be selected at once",
  calculator_bloodline: "Bloodline",
  calculator_no_bloodline: "None",
  calculator_bloodline_leader: "Leader Bloodline",
  calculator_skills_slot: "Skills (4 Slots)",
  calculator_my_side: "Our Side",
  calculator_enemy_side: "Enemy Side",
  calculator_my_damage_title: "Our Skills (hitting {{name}})",
  calculator_my_damage_hint: "Configure skills for your jinies (tap skill slots to select)",
  calculator_my_damage_no_target: "Select an enemy target to view our damage",
  calculator_enemy_damage_title: "Enemy Skills (hitting {{name}})",
  calculator_enemy_damage_hint: "Configure skills for enemy jinies (tap skill slots to select)",
  calculator_enemy_damage_no_target: "Select our target to view enemy damage",
  calculator_secondary_damage: "Secondary Damage (Mark Explosion)",
  calculator_my_mark_explode: "Our marks detonated",
  calculator_enemy_mark_explode: "Enemy marks detonated",
  calculator_status_edit: "Status Editor",
  calculator_phys_atk_change: "Phys ATK Change%",
  calculator_mag_atk_change: "Mag ATK Change%",
  calculator_phys_def_change: "Phys DEF Change%",
  calculator_mag_def_change: "Mag DEF Change%",
  calculator_speed_change: "Speed Change (absolute)",
  calculator_starfall_stacks: "Starfall Mark Stacks",
  calculator_search_pet: "Search jini name\u2026",
  calculator_select_skill: "Select Skill",
  calculator_no_skills_in_category: "No learnable skills in this category",
  calculator_from_lineup: "Import from Lineup",
  calculator_save_to_team: "Save Our Side",
  calculator_enter_battle: "Enter Battle",
  calculator_import_title: "Import from Lineup",
  calculator_no_teams: "No teams yet. Create one in the Party page first.",
  calculator_team_slot_format: "{{count}}/6 deployed (empty slots cleared)",
  calculator_team_slot_format_one: "{{count}}/6 deployed (empty slots cleared)",
  calculator_team_slot_format_other: "{{count}}/6 deployed (empty slots cleared)",
  calculator_use_existing_build: "Use Saved Build",
  calculator_back: "Back",
  calculator_build_pick_title: "Choose a Saved Build",
  calculator_build_pick_subtitle: "Load a complete saved setup from your saved builds",
  calculator_build_search_hint: "Search pet / form / build name",
  calculator_build_count: "{{count}} builds",
  calculator_build_count_one: "{{count}} build",
  calculator_build_count_other: "{{count}} builds",
  calculator_build_empty: "No matching builds. Save one on the Pet Builds page first.",
  calculator_no_saved_builds: "No saved builds yet",
  calculator_build_default_form: "Default form",
  calculator_build_skill_count: "{{count}}/4 skills",
  calculator_build_skill_count_one: "{{count}}/4 skills",
  calculator_build_skill_count_other: "{{count}}/4 skills",
  calculator_build_pet_missing: "The pet in this build is missing from the current catalog",
  calculator_need_both_sides: "Please add at least one jini on each side",
  calculator_save_no_pet: "Please add jinies to our side first",
  calculator_team_name: "Calculator Team",
  calculator_save_team_dialog_title: "Save My Side as Team",
  calculator_save_team_name_label: "Team name",
  calculator_save_team_default_name: "Calculator build {{month}}-{{day}} {{time}}",
  calculator_save_team_confirm: "Save",
  calculator_starfall_zero: "Starfall {{stacks}} stacks \xB7 No mark (0 stacks won't trigger explosion)",
  calculator_starfall_explode: "detonated",
  calculator_starfall_damage: "Phantom damage",
  calculator_starfall_detail: "Mark power {{power}} \xB7 ATK/DEF modifier {{modifier}}",
  calculator_no_target_explode: "No jinies selected on both sides, cannot calculate explosion",
  compare_title: "Jini Compare",
  compare_empty: "Please add jinies to compare",
  compare_add_link: "Add Jinies \u2192",
  compare_add: "+ Add Jinies",
  compare_clear: "Clear List",
  compare_switch_types: "Classes",
  compare_switch_stats: "Base Stats",
  compare_switch_trait: "Trait",
  compare_switch_skills: "Skill Pool",
  compare_col_pet: "Jini",
  compare_remove: "Remove",
  compare_height: "Height",
  compare_weight: "Weight",
  compare_total: "Total",
  compare_skill_count: "Skill Count",
  compare_select_title: "Select Jinies",
  compare_select_loading: "Loading\u2026",
  compare_select_load_failed: "Failed to load",
  compare_select_retry: "Retry",
  compare_search_placeholder: "Search jinies",
  compare_confirm_format: "Confirm ({{count}})",
  compare_confirm_format_one: "Confirm ({{count}})",
  compare_confirm_format_other: "Confirm ({{count}})",
  compare_clear_selection: "Clear Selection",
  compare_no_match: "No matching jinies",
  compare_stat_hp: "HP",
  compare_stat_attack: "Atk",
  compare_stat_magic_attack: "SpA",
  compare_stat_defense: "Def",
  compare_stat_magic_defense: "SpD",
  compare_stat_speed: "Speed",
  compare_switch_only_essential: "Essential only (stats, traits, skills)",
  compare_switch_hide_same: "Hide identical rows",
  compare_no_trait: "No trait",
  compare_unknown: "Unknown",
  compare_skill_group_base: "Level-up skills",
  compare_skill_group_stone: "Skill stones",
  compare_skill_group_bloodline: "Bloodline skills",
  compare_skill_count_n: "{{count}}",
  compare_skill_count_n_one: "{{count}}",
  compare_skill_count_n_other: "{{count}}",
  pet_detail_not_found: "Jini not found.",
  calculator_bloodline_type_suffix: " Bloodline",
  calculator_bloodline_switched: "Auto-switched to {{type}} bloodline",
  calculator_base_skill: "Base",
  calculator_stone_skill: "Stone",
  calculator_blood_skill: "Bloodline",
  battle_initializing: "Initializing battle\u2026",
  battle_engine_not_ready: "Battle engine not ready. Cannot start.",
  battle_init_failed_with_error: "Battle init failed: {{error}}",
  import_failed: "Import failed",
  export_failed: "Export failed, please retry",
  self_battle_team1: "Team 1",
  self_battle_team2: "Team 2",
  self_battle_assistant_snapshot_missing: "Assistant snapshot missing. Please go back to the Battle Assistant and restart.",
  self_battle_turn_execute_failed: "Turn execution failed",
  self_battle_switch_resolve_failed: "Switch resolve failed",
  self_battle_export_success: "Debug info exported to clipboard",
  self_battle_select_team1: "Select Team 1 lineup",
  self_battle_select_team2: "Select Team 2 lineup",
  self_battle_select_switch_pet: "Select replacement jini",
  self_battle_left_battlefield: "left the battlefield",
  self_battle_please_select_switch: "Please select a replacement jini",
  self_battle_reselect_skill: "Reselect Skill",
  self_battle_leader_extra_skill: "Leader form granted an extra skill. Please reselect this turn's skill.",
  self_battle_skill_data_missing: "Skill data missing",
  self_battle_new_skill: "New Skill",
  local_ai_battle_title: "AI Battle",
  local_ai_battle_engine_load_failed: "Battle engine (WASM) failed to load. Please refresh.",
  local_ai_battle_no_engine: "Battle engine not ready. Cannot start battle.",
  local_ai_battle_turn_grade: "{{turn}} turns \xB7 Grade {{grade}}",
  local_ai_battle_ai_opponent: "AI Opponent",
  local_ai_battle_energy: "Energy {{current}}/{{max}}",
  local_ai_battle_battlefield_roster: "Battlefield Roster",
  local_ai_battle_action_panel: "Our Actions ({{name}})",
  local_ai_battle_resonance_armed: "Resonance ready: {{name}} (activates on skill/switch submit) \xB7 Tap to cancel",
  local_ai_battle_resonance_default: "Resonance",
  local_ai_battle_ai_analyzing: "Analyzing\u2026",
  local_ai_battle_ai_suggestion: "AI Suggestion",
  local_ai_battle_resonance_ready: "Resonance (Armed)",
  local_ai_battle_resonance_unavailable: "Resonance (Unavailable)",
  local_ai_battle_execute_switch: "Execute Switch",
  local_ai_battle_end_turn: "End Turn",
  local_ai_battle_backpack_title: "Resonance Magic (Backpack)",
  local_ai_battle_resonance_exhausted: "Resonance magic exhausted",
  local_ai_battle_resonance_cooldown: "Cooldown {{turns}} turns",
  local_ai_battle_resonance_select_hint: "Select resonance magic, activates when submitting action",
  local_ai_battle_battle_result: "Victory!",
  local_ai_battle_battle_defeat: "Defeat",
  local_ai_battle_total_turns: "Total {{turns}} turns",
  local_ai_battle_alive_stats: "Alive: my side {{my}}/{{myTotal}} \xB7 opponent {{enemy}}/{{enemyTotal}}",
  local_ai_battle_battle_finished: "Battle ended",
  local_ai_battle_ai_improves: "AI opponent strength improves with your battles.",
  local_ai_battle_opponent_label: "AI Opponent (Lives {{lives}})",
  local_ai_battle_no_opponent_pet: "Opponent has no active jinies",
  local_ai_battle_player_label: "Our Side (Lives {{lives}})",
  local_ai_battle_no_player_pet: "Our side has no active jinies",
  local_ai_battle_power_fmt: "Pwr {{power}}\xB7{{category}}\xB7Cost {{cost}}",
  local_ai_battle_no_skill_data: "No skill data",
  matchmaking_title: "AI Battle",
  matchmaking_no_team: "No available teams. Please create a team first.",
  matchmaking_failed: "Matchmaking failed. Please retry.",
  matchmaking_status: "Matching AI opponent...",
  matchmaking_elapsed: "Waited {{seconds}} seconds",
  matchmaking_cancel: "Cancel Match",
  matchmaking_error_status_format: "Matchmaking error: {{status}}",
  matchmaking_hint: "AI Battle: Matching an AI opponent for you.",
  ai_perm_need_login: "AI battle requires signing in first.",
  ai_perm_session_expired: "Your session has expired. Please sign in again.",
  ai_perm_denied: "You don't have access to AI battle yet.",
  ai_perm_check_failed: "AI battle permission check failed ({{status}}).",
  ai_perm_network: "Network error. Unable to verify AI battle permission.",
  online_match_title: "Online Battle",
  online_match_select_team: "Select Battle Team",
  online_match_no_team: "No teams. Please create one in Party first.",
  online_match_start: "Start Matching",
  online_match_match_real: "Match real players, server-authoritative",
  online_match_matching_real: "Matching real players...",
  online_match_cancel: "Cancel Match",
  online_match_elapsed: "Waited {{seconds}}s",
  online_match_hint: "Battles are server-authoritative with real-time sync.",
  online_match_ai_fallback: "No real opponents available. Try AI Battle instead.",
  online_match_timeout: "Matchmaking timed out. Please retry.",
  online_match_queue_error: "Queue error: {{status}}",
  online_match_failed: "Matchmaking failed, please retry",
  online_match_failed_short: "Matchmaking failed",
  online_match_player_label: "Player: {{name}}",
  online_match_select_team_first: "Select a team to battle first",
  online_match_no_usable_pet: "No usable pets in this team. Configure pets on the Teams page first.",
  online_match_team_pet_count: "{{count}} pets",
  online_match_team_pet_count_one: "{{count}} pet",
  online_match_team_pet_count_other: "{{count}} pets",
  online_match_retry: "Retry",
  online_match_back_home: "Back to Home",
  online_match_starter_confirm_hint: "After matched, confirm your starter pet within {{seconds}} seconds",
  online_battle_not_found: "Battle info not found. Please match first.",
  online_battle_go_match: "Go Match",
  online_battle_match_cancelled: "Match Cancelled",
  online_battle_draw: "Draw",
  online_battle_trait_label: "Trait {{name}}",
  online_battle_leader_trait_label: "Leader trait {{name}}",
  online_battle_pet_fainted: "(Fainted)",
  online_battle_lives_text: "Alive \u2014 mine {{my}}/{{myTotal}} \xB7 foe {{opp}}/{{oppTotal}}",
  online_battle_victory: "Victory!",
  online_battle_defeat: "Defeat",
  online_battle_end_stat_turns: "Total turns",
  online_battle_end_stat_my_alive: "My alive",
  online_battle_end_stat_opp_alive: "Opponent alive",
  online_battle_energy: "Energy {{energy}}",
  online_battle_energy_cap: "Energy {{energy}}/{{cap}}",
  online_battle_side_my: "Me",
  online_battle_side_opponent: "Opponent",
  online_battle_fallback_player: "Player",
  battle_switch_count: "{{num}} available",
  battle_switch_confirm: "Confirm Switch",
  battle_switch_empty: "No pets available to switch",
  battle_resonance_armed_hint: "Resonance armed \u2014 takes effect on submit",
  battle_resonance_armed_wish: "Willpower armed \u2014 first skill replaced by Willpower Strike",
  battle_resonance_armed_evolution: "Evolution power armed \u2014 leader transform on submit",
  battle_resonance_armed_photosynthesis: "Photosynthesis armed \u2014 restore 50% HP on submit",
  battle_resonance_left: "Resonance left {{count}}",
  battle_resonance_left_one: "Resonance left {{count}}",
  battle_resonance_left_other: "Resonance left {{count}}",
  battle_resonance_cooldown: "Resonance cooldown {{count}} turns",
  battle_resonance_cooldown_one: "Resonance cooldown {{count}} turn",
  battle_resonance_cooldown_other: "Resonance cooldown {{count}} turns",
  battle_devotion_item: "Devotion\xB7{{name}}\xD7{{count}}",
  battle_devotion_item_one: "Devotion\xB7{{name}}\xD7{{count}}",
  battle_devotion_item_other: "Devotion\xB7{{name}}\xD7{{count}}",
  battle_choice_title: "Choose Skill Branch",
  battle_choice_light: "Light",
  battle_choice_dark: "Dark",
  battle_choice_hint: "Tap to choose and close",
  battle_bloodline_badge: "Bloodline",
  battle_bloodline_leader_badge: "Leader",
  battle_unknown_pet_short: "Unknown pet {{id}}",
  battle_unknown_player_short: "Player {{id}}",
  battle_banner_title: "\u{1F4E3} This turn",
  battle_banner_fast_forward: "Skip",
  battle_damage_crit: "CRIT",
  battle_weather_none: "No weather",
  battle_weather_turns_left: "({{turns}} turns left)",
  battle_skill_cost: "Cost {{cost}}",
  battle_info_status: "Status",
  battle_info_six_stats: "Stats",
  battle_info_speed_compare: "Speed Compare",
  battle_info_weakness: "Weakness & Resist",
  battle_info_no_matchup: "No matchups",
  battle_info_trait: "Trait",
  battle_info_skills: "Skills",
  battle_info_pow_cost: "PWR {{power}} \xB7 COST {{cost}}",
  battle_info_power: "Power {{power}}",
  battle_cat_physical: "Atk",
  battle_cat_magical: "Mag",
  battle_cat_defense: "Def",
  battle_cat_status: "Status",
  online_battle_end_reason: "End reason: {{reason}}",
  online_battle_idempotent: "idempotent",
  online_battle_new_record: "new record",
  online_battle_view_leaderboard: "View Leaderboard",
  online_battle_another_round: "Another Round",
  online_battle_vs: "{{name}}",
  online_battle_round_info: "Turn {{turn}} \uFF5C {{phase}}",
  online_battle_phase_battling: "In Battle",
  online_battle_phase_preparing: "Preparing",
  online_battle_energy_label: "Energy {{energy}}",
  online_battle_power_short: "Pwr {{power}}",
  online_battle_no_usable_skill: "No usable skills for current jini",
  online_battle_wait_opponent: "Waiting for opponent...",
  online_battle_forfeit: "Forfeit",
  online_battle_wait_opponent_join: "Waiting for opponent to join...",
  online_battle_wait_battle_start: "Waiting for battle to start..",
  online_battle_battle_log_hint: "Battle is about to start. Please confirm lead-off.",
  online_battle_log_title: "Battle Log",
  online_battle_full_log: "Full Log",
  online_battle_log_turn_n: "Turn {{turn}}",
  online_battle_log_turn_zero: "Opening",
  online_battle_log_empty: "No turn events recorded for this battle",
  online_battle_log_rounds_count: "{{count}} rounds in total",
  online_battle_log_rounds_count_one: "{{count}} round in total",
  online_battle_log_rounds_count_other: "{{count}} rounds in total",
  online_battle_log_turn_in_progress: "Round {{turn}} (in progress)",
  online_battle_coin_reward: "Match reward: +{{reward}} Loy Coins",
  online_battle_reconnected_toast: "Battle resumed",
  online_battle_reconnect_countdown: "Connection lost. Auto-reconnecting within {{seconds}}s",
  online_battle_reconnect_grace_expired: "Reconnect grace period exceeded. Try reconnecting now",
  online_battle_reconnect_attempt: "Attempt {{attempt}} \xB7 next retry in {{seconds}}s",
  online_battle_end_turn: "End Turn",
  online_battle_pick_action_hint: "Select an action first",
  online_battle_pending_switch: "Switch: {{name}}",
  online_battle_cancel_select: "Cancel selection",
  online_ready_rank_placeholder: "Rank Info",
  online_ready_room_chip: "Room {{roomId}}",
  online_ready_exit: "Exit",
  online_battle_evolution_subtitle: "Evolution Power triggered \u2014 choose an evolution direction",
  online_battle_evolution_trait: "Trait: {{trait}}",
  selfcombat_evolution_subtitle: "{{name}} used Evolution Power, choose an evolution direction",
  online_battle_evolution_fallback_hint: "No evolution directions available (data missing); evolving with the default direction",
  online_battle_evolution_fallback_confirm: "Confirm Evolution",
  online_battle_evolution_confirm: "Confirm",
  custom_room_title: "Custom Room",
  custom_room_creating: "Creating/Joining room...",
  custom_room_copy: "Copy Room Code",
  custom_room_copied: "Copied \u2713",
  custom_room_code_label: "Room Code",
  custom_room_wait_host: "Waiting for opponent... (Share the room code with friends)",
  custom_room_opponent_joined: 'Opponent "{{name}}" joined',
  custom_room_enter_battle: "Entering battle...",
  custom_room_leave: "Leave Room",
  custom_room_input_join_code: "Enter friend's room code to join",
  custom_room_code_placeholder: "6-digit code",
  custom_room_join: "Join Room",
  custom_room_create: "Create Room",
  custom_room_select_team_hint: "Please select a battle lineup in Showdown first.",
  custom_room_no_team: "No teams. Please create one in Party first.",
  custom_room_enter_battle_short: "Start Battle",
  custom_room_paste: "Paste",
  custom_room_paste_invalid: "No 6-digit room code found in the clipboard.",
  custom_room_recreate: "Recreate Room",
  custom_room_close: "Close",
  custom_room_copy_failed: "Copy failed. Please copy the room code manually.",
  custom_room_version_blocked: "A new version is available. Refresh the page before starting the battle.",
  custom_room_need_team: "Create a battle team on the Teams page first",
  custom_room_joined_host: "Joined room (host: {{name}})",
  custom_room_joined_waiting: "Joined room, waiting for the host to start...",
  custom_room_create_response_invalid: "Create failed: response missing room info",
  custom_room_create_failed: "Create failed: {{msg}}",
  custom_room_create_failed_generic: "Create failed, please retry",
  custom_room_error_closed: "Room expired or closed",
  custom_room_code_invalid: "Enter a 6-digit room code",
  custom_room_join_response_invalid: "Join failed: response missing room info",
  custom_room_join_failed: "Join failed: {{msg}}",
  custom_room_join_failed_generic: "Join failed, please retry",
  custom_room_room_not_found: "Room not found or closed",
  custom_room_start_failed: "Start failed: {{msg}}",
  custom_room_start_failed_generic: "Start failed, please retry",
  custom_room_start_conflict: "Cannot start yet: opponent not joined, offline, or battle already started",
  custom_room_start_not_host: "Only the host can start the battle",
  custom_room_return_room: "Back to Room",
  online_battle_recovered_session: "Previous battle restored, reconnecting\u2026",
  online_battle_reconnect_failed: "Battle no longer available, cannot reconnect",
  skill_name_tackle: "Tackle",
  battle_assistant_analyzing: "Analyzing\u2026",
  battle_assistant_reanalyze: "Re-analyze",
  battle_assistant_speed_click_to_view: "Tap to view",
  battle_assistant_lead_suggestion_title: "Lead-off Suggestion",
  battle_assistant_speed_value: "Speed {{range}}",
  battle_assistant_speed_iv: "Speed IV: {{range}}",
  battle_assistant_click_to_start: "Tap jini portraits to select lead-off. Start when both sides chosen.",
  battle_assistant_select_my_team: "From Team Library",
  battle_assistant_change_team: "Change Team",
  battle_assistant_team_count: "({{count}}/6 jinies)",
  battle_assistant_resonance_configured: "Resonance configured",
  battle_assistant_select_team_hint: "Select a 6-slot lineup from the team library. Create one in Party if needed.",
  battle_assistant_select_team_modal: "Select Our Lineup",
  battle_assistant_no_team_in_picker: "No teams. Create a full team in Party first.",
  battle_assistant_team_pet_count: "{{count}}/6 jinies deployed",
  battle_assistant_team_incomplete: "(Incomplete lineup, need 6)",
  battle_assistant_remove_slot: "Remove this slot",
  battle_scan_title: "Battle Assistant \xB7 Screenshot",
  battle_scan_heading: "Screenshot Recognition Coming Soon",
  battle_scan_desc: "When available, you can capture or upload battle screenshots. AI will auto-recognize both lineups and provide tactical advice.",
  battle_scan_pick_photo: "Pick from Gallery",
  battle_scan_take_photo: "Take Screenshot",
  backpack_photosynthesis: "Photosynthesis Heal",
  backpack_photosynthesis_desc: "Restore 50% max HP",
  backpack_btn: "Backpack",
  backpack_resonance: "Resonance",
  backpack_willpower: "Willpower Enhance",
  backpack_willpower_desc: "Replace first skill with Willpower Strike this turn",
  backpack_evolution: "Evolution Power",
  backpack_evolution_desc: "Leader bloodline evolution",
  ready_no_pets: "No jinies in team. Create one in Config first.",
  msg_center_menu_title: "Menu",
  conversation_no_preview: "No messages",
  conversation_menu_title: "Conversation Actions",
  conversation_delete_message: "This will only remove it from your list. The other party won't be affected. Delete?",
  conversation_unknown_user: "Unknown User",
  chat_send_failed: "Failed to send. Please try again later.",
  chat_send_blocked: "You have been blocked by this user and cannot send messages.",
  chat_connected: "Connected",
  login_title_app: "Loy Showdown",
  login_password_placeholder: "Please enter password",
  login_submit_loading: "Submitting\u2026",
  leaderboard_matches_format: "{{matches}} matches \xB7 Win rate {{rate}}%",
  leaderboard_rating_label: "Rating",
  analytics_empty_data: "No battle data",
  analytics_refreshing: "Refreshing\u2026",
  analytics_refresh_btn: "\u21BB Refresh",
  analytics_tab_overview: "Overview",
  analytics_tab_pets: "Jini Usage",
  analytics_tab_teams: "Popular Teams",
  analytics_stat_total_matches: "Total Matches",
  analytics_stat_unique_players: "Unique Players",
  analytics_stat_avg_rating: "Avg Rating",
  analytics_stat_avg_turns: "Avg Turns",
  analytics_resonance_prefix: "Resonance: ",
  proposal_category_balance: "Balance",
  proposal_category_feature: "New Feature",
  proposal_category_rule: "Rule Suggestion",
  proposal_category_other: "Other",
  proposal_status_voting: "Voting",
  proposal_status_implemented: "Implemented",
  proposal_status_draft: "Draft",
  proposal_list_login_confirm: "Login required to vote/publish.\n\nClick OK to go to login.",
  proposal_list_vote_failed: "Vote failed. Please try again later.",
  proposal_list_publish_confirm: "Login required to publish proposals.\n\nClick OK to go to login.",
  proposal_list_publish_failed: "Failed to publish. Please try again later.",
  proposal_list_empty_hint: "No proposals yet. Be the first to suggest one!",
  proposal_list_title_placeholder: "Proposal title (one sentence)",
  proposal_list_content_placeholder: "Proposal content (background / plan / expected outcome)",
  proposal_list_publish_btn: "Publish Proposal",
  proposal_list_publishing: "Publishing\u2026",
  proposal_detail_load_failed: "Failed to load proposal",
  proposal_detail_not_found: "Proposal not found",
  proposal_detail_back: "Back to proposals",
  proposal_detail_timeline: "Timeline",
  proposal_detail_timeline_empty: "No timeline records",
  proposal_detail_vote_for: "\u{1F44D} For",
  proposal_detail_vote_against: "\u{1F44E} Against",
  proposal_detail_vote_hint: "You can change your vote. Vote history is recorded in the timeline.",
  article_detail_not_found: "Article not found",
  article_detail_comment_send_failed: "Failed to send comment, please try again later",
  article_detail_like_failed: "Failed to like, please try again later",
  article_detail_dislike_failed: "Failed to dislike, please try again later",
  article_detail_comment_placeholder: "Write your comment\u2026",
  article_detail_comment_sending: "Sending\u2026",
  article_detail_no_comments: "No comments yet, be the first to comment",
  user_profile_follow_login_confirm: "Follow requires login. Click OK to go to login.",
  user_profile_lineup_no_members: "(No member data)",
  user_profile_not_found: "User not found or deactivated",
  user_profile_load_failed: "Failed to load profile, please check your network",
  edit_profile_sync_failed: "Nickname saved locally, but server sync failed (check login status)",
  edit_profile_saving: "Saving\u2026",
  term_glossary_count_suffix: "terms",
  term_glossary_no_match: "No matching terms",
  term_glossary_group_empty: "No {{group}} terms yet",
  term_glossary_load_failed: "Failed to load term glossary",
  term_glossary_not_found: "Term not found or has been deleted.",
  term_glossary_back: "Back to Glossary",
  term_glossary_alias: "Aliases: ",
  term_glossary_related_pets: "Related Jinies",
  term_glossary_related_skills: "Related Skills",
  term_glossary_related_terms: "Related Terms",
  term_glossary_trait: "Trait: ",
  term_glossary_no_related: "No related entities",
  term_glossary_container_pets_title: "Multi-effect trait hits",
  term_glossary_container_pets_sub: "Matched via a single effect of multi-effect traits",
  term_glossary_container_skills_title: "Multi-effect skill hits",
  term_detail_title: "Term Details",
  term_glossary_container_skills_sub: "Matched via a single effect of multi-effect skills",
  term_glossary_trait_hint: "The pets below are matched via trait descriptions \u2014 these are {{label}} traits, effects matched only",
  term_glossary_trait_buff: "trait buff",
  term_glossary_trait_debuff: "trait debuff",
  term_glossary_matched_effect: "Matched effect",
  team_edit_select_pet: "Select Jini",
  team_edit_search_pet_name: "Search jini name\u2026",
  team_edit_random_pet: "Random Jini",
  team_edit_random_pet_desc: "Available below Master rank, randomly drawn each battle (can specify class)",
  team_edit_random_type_title: "Random Jini \xB7 Specify Class",
  team_edit_random_type_desc: "Available below Master rank, randomly drawn each battle; can skip class (pure random)",
  team_edit_no_type_specified: "No class specified",
  team_edit_not_exist: "Team does not exist or has been deleted.",
  team_edit_back_to_party: "Back to Party",
  team_edit_same_family_conflict: "Cannot deploy jinies from the same family",
  team_edit_ai_propose: "AI team suggestions",
  team_edit_ai_title: "AI suggestions",
  team_edit_ai_candidate: "Suggested: {{name}}",
  team_edit_ai_uncovered: "Uncovered types",
  team_edit_ai_basis: "Basis",
  team_edit_ai_adopt: "Adopt",
  team_edit_ai_rotate: "Another one",
  team_edit_clipboard_empty: "Clipboard is empty",
  team_edit_lineup_parse_failed: "Lineup code parsing failed or no jinies matched",
  team_edit_lineup_duplicate_family: "Lineup code contains duplicate family jinies",
  team_edit_clipboard_read_failed: "Failed to read clipboard (browser may not be authorized), please paste manually",
  team_edit_select_pet_first: "Please select at least one jini before sharing",
  team_edit_lineup_copied_share: "Lineup code copied to clipboard, paste to share with friends",
  team_edit_share_failed: "Share failed, please try again",
  team_edit_lineup_copied: "Lineup code copied to clipboard",
  team_edit_lineup_copied_warnings: "Lineup code copied ({{count}} warnings)",
  team_edit_copy_need_member: "Select at least one pet before copying",
  team_edit_copy_failed: "Copy failed, please try again",
  team_edit_save_first_to_share: "Please save the lineup first before switching to public",
  team_edit_confirm_switch_shared: "Switch to public lineup: after saving, lineup will be shared to the lineup plaza. Confirm?",
  team_edit_confirm_switch_private: "Switch to private lineup: saving will no longer sync to plaza. Already shared versions remain unchanged. Confirm?",
  team_edit_skill_slot_full: "Skill slots full, please remove a skill first",
  team_edit_select_at_least_one: "Select at least one jini",
  team_edit_no_magic_confirm: "No resonance magic configured. Save anyway?",
  team_edit_mode_shared: "Public Lineup \xB7 Shared to Lineup Plaza",
  team_edit_mode_private: "Private Lineup \xB7 Saved locally and in cloud, visible only to you",
  team_edit_name_placeholder: "Team Name",
  team_edit_lineup_slots: "Lineup (6 Slots)",
  team_edit_no_magic: "No Resonance Magic",
  team_edit_import_lineup: "Import Lineup Code",
  team_edit_reselect_pet: "Reselect Pet",
  team_edit_import_warnings_title: "Import Completed (with warnings)",
  team_edit_import_warnings_ok: "Got it",
  team_edit_copy_lineup: "Copy Lineup Code",
  team_edit_share: "Share",
  team_edit_config: "Configure",
  team_edit_use_existing_build: "Use Existing Build",
  team_edit_form: "Form",
  team_edit_tab_bloodline: "Bloodline",
  team_edit_tab_qualification: "Qualification",
  team_edit_tab_skill: "Skill",
  team_edit_bloodline_none: "No Bloodline",
  team_edit_bloodline_suffix: " Bloodline",
  team_edit_bloodline_leader: "Leader Bloodline",
  team_edit_gulu_ball: "Gulu Ball (Contract Shape)",
  team_edit_gulu_ball_desc: "Gain different effects based on Gulu Ball on entry",
  team_edit_ball_unspecified: "Unspecified",
  team_edit_ball_normal: "Normal Ball",
  team_edit_ball_normal_effect: "ATK/DEF/SPD +5%",
  team_edit_ball_advanced: "Advanced Ball",
  team_edit_ball_advanced_effect: "ATK/DEF/SPD +10%",
  team_edit_ball_king: "King Ball",
  team_edit_ball_king_effect: "ATK/DEF/SPD +15%",
  team_edit_ball_beautiful: "Beautiful Ball",
  team_edit_ball_beautiful_effect: "Reduce opponent 30% dual ATK, +20 skill power",
  team_edit_ball_thermo: "Thermo Ball",
  team_edit_ball_thermo_effect: "Opponent gets 4 burn + 1 freeze stacks",
  team_edit_ball_photo: "Photo Ball",
  team_edit_ball_photo_effect: "Restore 10% HP + 40% MATK on entry",
  team_edit_ball_net: "Net Ball",
  team_edit_ball_net_effect: "Cost -1, combo +1",
  team_edit_ball_insulated: "Insulated Ball",
  team_edit_ball_insulated_effect: "Gain 50 SPD on entry, opponent gets 1 poison stack",
  team_edit_ball_sand_washing: "Sand Washing Ball",
  team_edit_ball_sand_washing_effect: "Opponent SPD -40, DEF -40%, combo -2",
  team_edit_ball_transform: "Transform Ball",
  team_edit_ball_transform_effect: "Gain 30% dual DEF, opponent gets 1 meteor stack",
  team_edit_ball_dark_star: "Dark Star Ball",
  team_edit_ball_dark_star_effect: "Gain 30% lifesteal, drain 1 opponent energy",
  team_edit_ball_bellicose: "Bellicose Ball",
  team_edit_ball_bellicose_effect: "Reduce opponent 40% MDEF, gain 40% PATK",
  team_edit_ball_light_catching: "Light Catching Ball",
  team_edit_ball_light_catching_effect: "No effect",
  team_edit_ball_prism: "Prism Ball",
  team_edit_ball_prism_effect: "Randomly pick one of the other 13 ball effects, all values halved",
  team_edit_nature: "Nature",
  team_edit_nature_plus: "Increased Stat",
  team_edit_nature_minus: "Decreased Stat",
  team_edit_not_selected: "Not Selected",
  team_edit_skill: "Skill",
  position_rule_category_main: "Main Position",
  position_rule_category_role: "Team Role",
  position_rule_category_mark: "Mark Clear",
  position_rule_section_meaning: "What it means",
  position_rule_section_score: "Score breakdown",
  position_rule_total_score: "Total: ",
  position_rule_threshold: "Threshold: {{value}}",
  team_edit_tags: "Tags",
  team_edit_tag_main: "Main",
  team_edit_tag_backup: "Backup",
  team_edit_tag_test: "Test",
  team_edit_desc_placeholder: "Team description\u2026",
  team_edit_save: "Save Team",
  team_edit_select_build: "Select Existing Build",
  team_edit_no_builds: "No existing builds. Please create one in the Jini Build page first.",
  team_edit_no_rule_desc: "No description available",
  pet_build_edit_search_pet_name: "Search jini name\u2026",
  pet_build_edit_stat_hp: "HP",
  pet_build_edit_stat_attack: "PATK",
  pet_build_edit_stat_magic_attack: "MATK",
  pet_build_edit_stat_defense: "DEF",
  pet_build_edit_stat_magic_defense: "MDEF",
  pet_build_edit_stat_speed: "SPD",
  pet_build_edit_bloodline_none: "No Bloodline",
  pet_build_edit_bloodline_suffix: " Bloodline",
  pet_build_edit_bloodline_leader: "Leader Bloodline",
  pet_build_edit_ball_normal: "Normal Ball",
  pet_build_edit_ball_normal_effect: "ATK/DEF/SPD +5%",
  pet_build_edit_ball_advanced: "Advanced Ball",
  pet_build_edit_ball_advanced_effect: "ATK/DEF/SPD +10%",
  pet_build_edit_ball_king: "King Ball",
  pet_build_edit_ball_king_effect: "ATK/DEF/SPD +15%",
  pet_build_edit_ball_beautiful: "Beautiful Ball",
  pet_build_edit_ball_beautiful_effect: "Reduce opponent 30% dual ATK, +20 skill power",
  pet_build_edit_ball_thermo: "Thermo Ball",
  pet_build_edit_ball_thermo_effect: "Opponent gets 4 burn + 1 freeze stacks",
  pet_build_edit_ball_photo: "Photo Ball",
  pet_build_edit_ball_photo_effect: "Restore 10% HP + 40% MATK on entry",
  pet_build_edit_ball_net: "Net Ball",
  pet_build_edit_ball_net_effect: "Cost -1, combo +1",
  pet_build_edit_ball_insulated: "Insulated Ball",
  pet_build_edit_ball_insulated_effect: "Gain 50 SPD on entry, opponent gets 1 poison stack",
  pet_build_edit_ball_sand_washing: "Sand Washing Ball",
  pet_build_edit_ball_sand_washing_effect: "Opponent SPD -40, DEF -40%, combo -2",
  pet_build_edit_ball_transform: "Transform Ball",
  pet_build_edit_ball_transform_effect: "Gain 30% dual DEF, opponent gets 1 meteor stack",
  pet_build_edit_ball_dark_star: "Dark Star Ball",
  pet_build_edit_ball_dark_star_effect: "Gain 30% lifesteal, drain 1 opponent energy",
  pet_build_edit_ball_bellicose: "Bellicose Ball",
  pet_build_edit_ball_bellicose_effect: "Reduce opponent 40% MDEF, gain 40% PATK",
  pet_build_edit_ball_light_catching: "Light Catching Ball",
  pet_build_edit_ball_light_catching_effect: "No effect",
  pet_build_edit_ball_prism: "Prism Ball",
  pet_build_edit_ball_prism_effect: "Randomly pick one of the other 13 ball effects, all values halved",
  pet_build_edit_select_pet_first: "Please select a jini first",
  pet_build_edit_publish_need_login: "Publishing jini builds to the plaza requires login. You can only save locally when not logged in. Click OK to log in.",
  pet_build_edit_update_success: "Updated successfully",
  pet_build_edit_publish_success: "Published successfully",
  pet_build_edit_save_local_sync_fail: "Saved locally, but plaza sync failed. Please try again later.",
  pet_build_edit_save_local_sync_fail_reason: "Saved locally, but plaza sync failed: {{msg}}",
  pet_build_edit_save_fail: "Save failed, please try again later",
  pet_build_edit_mode_shared: "Public Build \xB7 Published to Jini Build Plaza",
  pet_build_edit_mode_private: "Private Build \xB7 Visible only to you",
  pet_build_edit_desc_label: "Build Description (Optional)",
  pet_build_edit_desc_placeholder: "Leave empty to auto-use 'Jini Name \xB7 Form Name' as title",
  pet_build_edit_publish_desc_label: "Publish Description (Optional, shown in plaza)",
  pet_build_edit_publish_desc_placeholder: "Introduce your build strategy to other players\u2026",
  pet_build_edit_switch_pet: "Switch Jini",
  pet_build_edit_bloodline: "Bloodline",
  pet_build_edit_gulu_ball: "Gulu Ball (Contract Shape)",
  pet_build_edit_gulu_ball_desc: "Gain different effects based on Gulu Ball on entry",
  pet_build_edit_ball_unspecified: "Unspecified",
  pet_build_edit_nature: "Nature",
  pet_build_edit_nature_plus: "Boost stat",
  pet_build_edit_nature_minus: "Reduce stat",
  nature_stat_plus_label: "+ {{stat}}",
  nature_stat_minus_label: "\u2212 {{stat}}",
  pet_build_edit_not_selected: "Not Selected",
  pet_build_edit_iv_label: "IVs (Tier 0-10)",
  pet_build_edit_skill: "Skill",
  pet_build_edit_no_skills: "No skill data for this form",
  pet_build_edit_tags: "Build Tags",
  pet_build_edit_saving: "Saving\u2026",
  pet_build_edit_update_publish: "Update & Publish",
  pet_build_edit_publish: "Publish Build",
  pet_build_edit_save: "Save Build",
  pet_build_edit_not_exist: "Build does not exist or has been deleted.",
  pet_build_edit_back: "Back to Jini Builds",
  pet_build_edit_iv_count: "Individual Values ({{selected}} / {{max}} selected)",
  pet_build_edit_iv_hint: "Click to select a value; click again to deselect. Up to 3 stats at once.",
  pet_build_edit_iv_share_hint: "Tip: use real IVs for local battles; when shared to the community, selected IVs are auto-maxed.",
  pet_build_edit_iv_max_error: "At most 3 individual values can be selected at the same time",
  pet_build_edit_bloodline_removed: "Bloodline changed, auto-removed {{names}}",
  pet_build_edit_filter_all: "All",
  pet_build_edit_filter_base: "Basic",
  pet_build_edit_filter_stone: "Stone",
  pet_build_edit_filter_bloodline: "Bloodline",
  pet_build_edit_skill_empty: "No skills",
  pet_build_edit_skill_need_bloodline: "Select a bloodline first",
  pet_build_edit_slots_full: "Skill slots are full, remove one first",
  editor_skill_dup_hint: "This pet family can carry Copy/Borrow/Mind-read skills more than once",
  pet_build_edit_tag_placeholder: "Enter a custom tag",
  pet_build_edit_tag_add: "Add",
  pet_build_edit_save_success: "Saved successfully",
  pet_build_edit_picker_title: "Select Pet",
  pet_build_edit_picker_count: "{{count}} pets total",
  pet_build_edit_picker_empty: "No matching pets",
  pet_build_edit_picker_clear_types: "Clear types",
  msg_settings_notify_scope: "Notification Scope",
  msg_settings_reply_mention: "Replies & Mentions",
  msg_settings_reply_mention_desc: "Receive replies and mentions from whom",
  msg_settings_like: "Likes",
  msg_settings_like_desc: "Receive like notifications from whom",
  msg_settings_new_follower: "New Followers",
  msg_settings_new_follower_notify: "New Follower Alert",
  msg_settings_new_follower_notify_desc: "Whether to receive new follower notifications",
  msg_settings_other_notify: "Other Notifications",
  msg_settings_official: "Official Messages",
  msg_settings_official_desc: "Receive system notifications and official announcements",
  msg_settings_stranger: "Stranger Messages",
  msg_settings_stranger_desc: "Receive DMs from non-followed users",
  msg_settings_badge: "Home Badge",
  msg_settings_badge_desc: "Show unread message count badge on home page",
  msg_settings_smart_filter: "Smart Filter",
  msg_settings_smart_filter_desc: "Auto-filter suspected harassment DMs",
  msg_settings_block_words: "Blocked Words",
  msg_settings_block_words_list: "Blocked Word List",
  msg_settings_block_words_desc: "Messages containing these words will not trigger notifications",
  msg_settings_block_word_input: "Enter blocked word",
  anti_harass_short_term: "Short-term Protection",
  anti_harass_one_click: "One-Click Anti-Harassment",
  anti_harass_duration: "Protection Duration",
  anti_harass_audience: "Protected Audience",
  anti_harass_not_enabled: "Not Enabled",
  anti_harass_permanent_valid: "Permanently Valid",
  anti_harass_expiry_time: "Expires: ",
  anti_harass_unknown: "Unknown",
  anti_harass_long_term: "Long-term Protection",
  anti_harass_blacklist: "Blacklist Management",
  anti_harass_no_blocked: "No blocked users",
  anti_harass_block_time: "Blocked on: ",
  anti_harass_unblock: "Unblock",
  anti_harass_unblock_ok: "Unblocked",
  anti_harass_unblock_failed: "Unblock failed, please try again later",
  feedback_login_required: "Please log in before submitting feedback",
  feedback_submit_section: "Submit Feedback",
  feedback_my_section: "My Feedback",
  feedback_type: "Type",
  feedback_description: "Description",
  feedback_description_placeholder: "Describe your issue or suggestion (screenshots optional)",
  feedback_description_required: "Please fill in the feedback description",
  feedback_env_info_hint: "Environment info (platform, browser user agent, current page URL) is attached automatically on submit to help developers locate issues faster",
  feedback_screenshot_count: "Screenshots ({{current}}/{{max}}, max 2MB each)",
  feedback_screenshot_closed: "Screenshot upload is disabled. Feedback will be submitted without screenshots (re-enable in Settings)",
  feedback_screenshot_too_many: "Maximum 5 screenshots allowed",
  feedback_screenshot_too_large: '"{{name}}" exceeds 2MB, skipped',
  feedback_submit_success: "Submitted, thank you for your feedback",
  feedback_submit_button: "Submit Feedback",
  feedback_submit_failed: "Submission failed: {{message}}",
  feedback_operation_failed: "Operation failed, please try again: {{message}}",
  feedback_load_list_failed: "Failed to load feedback list: {{message}}",
  feedback_loading: "Loading\u2026",
  feedback_empty: "No feedback records yet",
  feedback_resolved: "Resolved",
  tools_hub_search_button: "Search",
  tools_hub_clear_search: "Clear Search",
  tools_hub_search_empty: "No matching results found. Try adjusting your keywords (supports multiple words and pinyin)",
  tools_hub_search_failed: "Search failed",
  tools_hub_search_failed_hint: "Failed to load the data catalog. Please check that the data pack is imported correctly",
  tools_hub_pets_section: "Jinies ({{count}})",
  tools_hub_pets_section_one: "Jini ({{count}})",
  tools_hub_pets_section_other: "Jinies ({{count}})",
  tools_hub_traits_section: "Traits ({{count}})",
  tools_hub_traits_section_one: "Trait ({{count}})",
  tools_hub_traits_section_other: "Traits ({{count}})",
  tools_hub_skills_section: "Skills ({{count}})",
  tools_hub_skills_section_one: "Skill ({{count}})",
  tools_hub_skills_section_other: "Skills ({{count}})",
  tools_hub_power: "Power",
  transmission_title: "Transmission Simulation",
  transmission_select_pet: "Select Jini (Optional)",
  transmission_all_skills: "All Skills (Transmission > 0)",
  transmission_slot: "Slot",
  transmission_select_skill: "Select Skill",
  transmission_no_skills: "No skills in this category",
  transmission_filter_all: "All",
  transmission_filter_base: "Basic",
  transmission_filter_stone: "Skill Stone",
  transmission_filter_bloodline: "Bloodline",
  transmission_filter_transmission: "Transmission",
  transmission_label: "Transmission",
  transmission_round: "Round",
  transmission_initial: "Initial",
  transmission_round_n: "Round {{n}}",
  transmission_hint: "Select 4 skills to see position changes over the first 5 natural rounds",
  transmission_pick_pet_hint: "Tap to pick a pet (filters the skill pool)",
  transmission_no_pet_match: "No matching pet",
  transmission_slots_title: "Skills (tap to select, drag to reorder)",
  transmission_no_transmission: "No transmission",
  transmission_summary_with: "Current combo contains transmission skills; simulation runs automatically once 4 skills are selected",
  transmission_summary_without: "None of the current skills has a transmission value; positions will not change",
  transmission_principle_tooltip: "How transmission works",
  transmission_principle_title: "Transmission Principles",
  transmission_principle_rules_title: "Core Rules:",
  transmission_principle_rules: "1. At the start of each round, transmission values reset to their initial values (transmission is an intrinsic skill property)\n2. Before each round starts, one full transmission executes: the leftmost transmission block moves down 1 slot repeatedly until its value is used up\n3. Adjacent transmission skills move together as one block\n4. A transmission block can only swap with skills whose transmission value is 0\n5. Positions carry over across rounds (the next round starts from the positions after the previous transmission)\n6. Pet traits may grant extra transmission counts to skills in specific slots",
  transmission_principle_example_title: "Examples:",
  transmission_principle_example: "A1 B1 C0 D0 (A and B each have transmission 1)\n\u2192 Round 1: A and B form a block and move down 1 slot \u2192 C0 A1 B1 D0\n\u2192 Round 2: the block moves down 1 more slot \u2192 C0 D0 A1 B1\n\nA2 B0 C0 D0 (A has transmission 2)\n\u2192 Round 1: A moves down 2 slots at once \u2192 B0 C0 A2 D0\n\u2192 Round 2: A keeps moving and wraps back to slot 1 \u2192 A2 C0 D0 B0",
  transmission_principle_sources_title: "References:",
  transmission_principle_sources: "\u2022 TapTap guide \u201CLearn the Mechanical Rotation Principle in One Go\u201D\n\u2022 rocopvp.tzrain.wiki/transmission",
  transmission_position_table: "Position Table",
  transmission_stable_hint: "No more changes after round {{n}}",
  transmission_no_change: "Positions never change",
  transmission_load_failed_skills: "Failed to load skill data",
  transmission_load_failed_pets: "Failed to load pet data",
  transmission_jump: "Go to Transmission Simulation",
  transmission_back_to: "Back to {{page}}",
  transmission_back: "Go back",
  pet_build_detail_loading: "Loading\u2026",
  pet_build_detail_back: "Back to Builds",
  pet_build_detail_shared: "Shared",
  pet_build_detail_share: "Share",
  pet_build_detail_link_copied: "Link copied. Share it with friends!",
  pet_build_detail_edit: "Edit",
  pet_build_detail_nature: "Nature",
  pet_build_detail_not_selected: "Not selected",
  pet_build_detail_skill_short: "Skills",
  pet_build_detail_no_skills: "No skills",
  pet_build_detail_description: "Description",
  pet_build_detail_not_found: "Build does not exist or has been deleted.",
  pet_build_detail_author_post: "Author Post",
  pet_build_detail_view_author: "View Author Profile \u203A",
  pet_build_detail_unknown_user: "Unknown User",
  pet_build_detail_delete: "Delete",
  pet_build_detail_liked: "Liked \u{1F44D}",
  pet_build_detail_like: "\u{1F44D} Like",
  pet_build_detail_disliked: "Disliked \u{1F44E}",
  pet_build_detail_dislike: "\u{1F44E} Dislike",
  pet_build_detail_withdraw: "Withdraw Post",
  pet_build_detail_copied: "Copied \u2713",
  pet_build_detail_copy: "Copy Build",
  pet_build_detail_comment: "Comments",
  pet_build_detail_comment_placeholder: "Write a comment\u2026",
  pet_build_detail_comment_sending: "Sending\u2026",
  pet_build_detail_comment_button: "Comment",
  pet_build_detail_comments_empty: "No comments yet. Be the first to comment!",
  pet_build_detail_comments_load_failed: "Failed to load comments. Please try again later.",
  pet_build_detail_interact_login_confirm: "Login required to interact. Click OK to go to login.",
  pet_build_detail_operation_failed: "Operation failed, please try again later",
  pet_build_detail_copy_failed: "Copy failed, please copy manually",
  pet_build_detail_withdraw_confirm: "Are you sure you want to withdraw this post? It will no longer be visible in the plaza.",
  pet_build_detail_withdraw_success: "Post withdrawn successfully",
  pet_build_detail_load_failed: "Failed to load",
  pet_build_detail_load_failed_sub: "Network error or server unreachable, please try again later",
  pet_build_detail_retry: "Retry",
  pet_build_detail_not_found_sub: "This post may have been withdrawn by its author",
  pet_build_detail_iv_label: "IV Boosts",
  pet_build_detail_bloodline_label: "Bloodline",
  pet_build_detail_ball_label: "Gulu Ball",
  pet_build_detail_report: "Report",
  pet_build_detail_report_todo: "Reporting is not available yet",
  pet_build_detail_more_actions: "More actions",
  pet_build_list_no_skills: "No skills configured",
  pet_build_list_count: "{{count}} builds",
  pet_build_list_count_one: "{{count}} build",
  pet_build_list_count_other: "{{count}} builds",
  pet_build_list_count_filtered: "{{count}} builds (of {{total}})",
  pet_build_list_count_filtered_one: "{{count}} build (of {{total}})",
  pet_build_list_count_filtered_other: "{{count}} builds (of {{total}})",
  pet_build_list_clear_filter: "Clear filters",
  pet_build_list_delete_title: "Delete Build",
  pet_build_list_delete_confirm: 'Delete the build for "{{name}}"?',
  pet_build_list_sync_title: "Build Cloud Sync",
  pet_build_list_sync_login_confirm: "Cloud sync requires an account. Tap OK to log in.",
  pet_build_list_sync_restore_title: "Restore from Cloud",
  pet_build_detail_title: "Build Details",
  pet_build_edit_title: "Edit Build",
  pet_build_list_title: "Jini Build",
  pet_build_list_sync_restore_confirm: "Restoring from cloud will overwrite ALL local builds with cloud data (unsynced local changes will be lost). Continue?",
  pet_build_detail_withdraw_failed: "Withdrawal failed, please try again later",
  pet_build_detail_comment_login_confirm: "Login required to comment. Click OK to go to login.",
  pet_build_detail_comment_failed: "Failed to send comment, please try again later",
  pet_build_detail_delete_comment_confirm: "Are you sure you want to delete this comment?",
  pet_build_detail_delete_comment_failed: "Delete failed, please try again later",
  pet_build_detail_block: "Block",
  pet_build_detail_block_confirm: "Blocking {{name}} will hide their builds from the plaza.\n\nBlock this user?",
  pet_build_detail_block_ok: "User blocked",
  battle_list_title: "Battle History",
  battle_list_search_placeholder: "Search battles\u2026",
  battle_list_filter_all: "All",
  battle_list_filter_win: "Victory",
  battle_list_filter_loss: "Defeat",
  battle_list_result_win: "Victory",
  battle_list_result_loss: "Defeat",
  battle_list_result_draw: "Draw",
  battle_list_empty: "No battle records yet",
  battle_list_empty_hint: "Records will appear after completing a battle",
  battle_list_no_match: "No matching battles found",
  battle_list_no_match_hint: "Try adjusting search or filters",
  battle_list_turns_format: "{{turns}} turns \xB7 {{time}}",
  battle_list_filter_draw: "Draw",
  battle_list_count_format: "{{count}} of {{total}} battles",
  battle_list_count_format_one: "{{count}} of {{total}} battles",
  battle_list_count_format_other: "{{count}} of {{total}} battles",
  battle_list_count_simple: "{{count}} battles",
  battle_list_count_simple_one: "{{count}} battle",
  battle_list_count_simple_other: "{{count}} battles",
  battle_list_clear_filter: "Clear Filters",
  battle_list_local_sim: "Local Simulation",
  battle_login_required: "Online battle requires signing in first.",
  version_mismatch_title: "Version Mismatch",
  version_mismatch_web_desc: "A new version is available. Please update before starting an online battle.",
  version_mismatch_go_update: "Update Now",
  data_hub_title: "Data",
  data_hub_tab_pets: "Jinies",
  data_hub_tab_teams: "Teams",
  data_hub_subtab_tier: "Tier",
  data_hub_subtab_usage: "Win Rate & Usage",
  data_hub_subtab_evaluation: "Evaluation",
  data_hub_range_season: "Season",
  data_hub_range_7d: "7 Days",
  data_hub_range_30d: "1 Month",
  data_hub_season_current: "Current Season",
  data_hub_season_active: " (Active)",
  data_hub_season_load_failed: "Failed to load seasons",
  data_hub_loading: "Loading\u2026",
  data_hub_empty: "No data",
  data_hub_empty_hint: "Stats will appear after battle data is uploaded",
  data_hub_load_failed: "Failed to load data",
  data_hub_header_rank: "Rank",
  data_hub_header_pet: "Jini",
  data_hub_header_winrate: "Win Rate",
  data_hub_header_usage: "Usage",
  data_hub_tier_count: "{{count}} jinies",
  data_hub_tier_count_one: "{{count}} jini",
  data_hub_tier_count_other: "{{count}} jinies",
  data_hub_team_tier_count: "{{count}} teams",
  data_hub_team_tier_count_one: "{{count}} team",
  data_hub_team_tier_count_other: "{{count}} teams",
  data_hub_tier_percentile_t0: "Top 10%",
  data_hub_tier_percentile_t1: "10%-25%",
  data_hub_tier_percentile_t2: "25%-50%",
  data_hub_tier_percentile_t3: "50%-100%",
  data_hub_smoothed_winrate: "Smoothed {{smoothed}}% \xB7 Raw {{raw}}%",
  data_hub_usage_count: "{{count}} runs",
  data_hub_usage_count_one: "{{count}} run",
  data_hub_usage_count_other: "{{count}} runs",
  data_hub_usage_share_note: "incl. {{num}} shares",
  data_hub_insufficient_sample: "Low sample",
  plaza_lineup_search_hint: "Search title / jini name / description",
  plaza_lineup_sort_latest: "Latest",
  plaza_lineup_sort_popular: "Popular",
  plaza_lineup_loading: "Loading\u2026",
  plaza_lineup_load_error: "Failed to load lineup plaza",
  plaza_lineup_retry: "Retry",
  plaza_lineup_empty: "No shared lineups",
  plaza_lineup_empty_hint: "Lineups will appear here after being published",
  plaza_lineup_load_more: "Load more ({{count}} loaded)",
  plaza_lineup_default_author: "Player",
  plaza_lineup_sort_common: "Common",
  plaza_lineup_search_disabled_hint: "Search is not available in Common mode",
  plaza_common_empty: "No popular templates yet",
  plaza_common_empty_hint: "Templates matched via Battle Assistant will appear here",
  plaza_common_usage: "Uses",
  plaza_common_likes: "Likes",
  plaza_lineup_view_original: "View original lineups",
  plaza_common_related_empty: "No related shared lineups yet",
  plaza_common_time_range: "Time range",
  plaza_common_time_season: "Season",
  plaza_common_time_7d: "7 days",
  plaza_common_time_30d: "1 month",
  plaza_common_season_current: "Current season",
  plaza_detail_back: "Back to Lineup Plaza",
  lineup_detail_title: "Lineup Details",
  lineup_plaza_title: "Lineup Plaza",
  plaza_detail_view_author: "View Author Profile \u203A",
  plaza_detail_share: "Share",
  plaza_detail_share_no_data: "Cannot generate the share image: local pet data for this lineup is missing",
  plaza_detail_coverage_title: "Type Coverage",
  plaza_detail_coverage_covered: "Covered",
  plaza_detail_coverage_uncovered: "Uncovered",
  plaza_detail_coverage_advantage: "Advantageous Against",
  plaza_detail_coverage_disadvantage: "Disadvantageous Against",
  plaza_detail_analysis_title: "Lineup Analysis",
  plaza_detail_edit: "Edit",
  plaza_detail_edit_no_data: "Cannot edit: local pet data for this lineup is missing",
  plaza_detail_unshare: "Unshare",
  plaza_detail_unshare_confirm: "After unsharing, this lineup will no longer be shown in the Plaza.\nYour local team will be kept.\n\nUnshare now?",
  plaza_detail_unshare_done: "Unshared",
  plaza_detail_unshare_failed: "Failed to unshare, please try again later",
  plaza_detail_team_members: "Team Members",
  plaza_detail_no_members: "No member data",
  plaza_detail_like: "\u{1F44D} Like",
  plaza_detail_liked: "Liked \u{1F44D}",
  plaza_detail_dislike: "\u{1F44E} Dislike",
  plaza_detail_disliked: "Disliked \u{1F44E}",
  plaza_detail_copy: "Copy Lineup",
  plaza_detail_copied: "Copied \u2713",
  plaza_detail_comment_section: "Comments",
  plaza_detail_comment_placeholder: "Write a comment\u2026",
  plaza_detail_comment_send: "Comment",
  plaza_detail_comment_sending: "Sending\u2026",
  plaza_detail_comments_empty: "No comments yet, be the first to comment",
  plaza_detail_lineup_not_found: "Lineup not found",
  plaza_detail_lineup_load_failed: "Failed to load lineup, please check your network and retry",
  plaza_detail_retry: "Retry",
  plaza_detail_confirm_delete_comment: "Are you sure you want to delete this comment?",
  plaza_detail_delete: "Delete",
  plaza_detail_operation_failed: "Operation failed, please try again later",
  plaza_detail_copy_failed: "Copy failed, please copy manually",
  plaza_detail_comment_failed: "Failed to send comment, please try again later",
  plaza_detail_delete_failed: "Delete failed, please try again later",
  plaza_detail_block: "Block",
  plaza_detail_block_confirm: "Blocking {{name}} will hide their lineups from the plaza.\n\nBlock this user?",
  plaza_detail_block_ok: "User blocked",
  plaza_lineup_pull_hint: "Pull down to refresh",
  plaza_lineup_release_hint: "Release to refresh",
  plaza_detail_comment_load_failed: "Failed to load comments, please try again later",
  plaza_detail_report_todo: "Reporting is coming soon",
  plaza_detail_report: "Report",
  plaza_detail_bloodline_leader: "Leader bloodline",
  plaza_detail_bloodline_element_format: "Type \xB7 {{name}}",
  plaza_detail_replies_count_format: "{{num}} replies",
  self_battle_replay_prev: "\u23EE Prev step",
  self_battle_replay_pause: "\u23F8 Pause",
  self_battle_replay_play: "\u25B6 Full replay",
  self_battle_replay_next: "\u23ED Next step",
  self_battle_replay_banner_text: "Replay mode \xB7 viewing moves already made this battle; exit to continue playing",
  self_battle_replay_exit: "Exit replay",
  comment_report_confirm: "Report this comment?",
  comment_report_reason_prompt: "Enter the reason for reporting:",
  comment_report_success: "Report submitted. Thank you.",
  comment_report_failed: "Failed to submit report, please try again later",
  plaza_detail_copy_degraded: "Local pet data missing \u2014 copied a simplified lineup code (not importable in game)",
  local_ai_battle_skill_power: "Pwr:{{power}}",
  local_ai_battle_switch_title: "Select Replacement Jini",
  local_ai_battle_switch_fainted: "fainted",
  local_ai_battle_switch_left: "left the battlefield",
  local_ai_battle_switch_prompt: "{{name}} {{reason}}, please select a replacement",
  local_ai_battle_no_switch_available: "No jinies available to switch in",
  local_ai_battle_reselect_title: "Reselect Skill",
  local_ai_battle_reselect_hint: "Leader form granted an extra skill. Please reselect this turn's skill.",
  local_ai_battle_reselect_skill_missing: "Skill data missing",
  local_ai_battle_reselect_new_skill: "New Skill",
  local_ai_battle_ai_title: "AI Suggestion",
  local_ai_battle_ai_no_suggestion: "No suggestion available (no legal actions)",
  local_ai_battle_opponent_roster: "AI",
  local_ai_battle_player_roster: "Our Side",
  local_ai_battle_toggle_skill: "Skill",
  local_ai_battle_toggle_switch: "Switch",
  local_ai_battle_skill_cost: "Cost:{{cost}}",
  calculator_form_label: "Form",
  calculator_bloodline_label: "Bloodline",
  calculator_skill_slot_number: "Skill {{index}}",
  calculator_team_saved: 'Team "{{name}}" saved ({{count}} jinies)',
  calculator_team_saved_one: 'Team "{{name}}" saved ({{count}} jini)',
  calculator_team_saved_other: 'Team "{{name}}" saved ({{count}} jinies)',
  calculator_label_physical: "Phy",
  calculator_label_magical: "Mag",
  calculator_starfall_on_target: "on",
  calculator_starfall_name: "Starfall",
  team_edit_position_origin: "High attack BST (top 30%) or carries counter-status/mark/weather/buff skills",
  team_edit_position_terminal: "Hard-matched species list (13 core finishers dependent on teammates)",
  team_edit_position_intercept: "Carries stat-clear/defense skills with high durability",
  team_edit_position_transfer: "Carries exit (flee/quick/cover) or priority skills",
  team_edit_position_support: "Buff skills + passing gifts/cleanse, or specific support combos",
  team_edit_position_joint_attack: "Supplements class coverage not covered by terminal (non-terminal jinies)",
  team_edit_position_joint_defense: "Supplements resistance not covered by intercept (non-intercept jinies)",
  team_edit_position_clear_mark: "Carries mark-clear skills (purge/burn brand/scavenge, etc.)",
  team_edit_position_clear_mark_label: "Purge",
  team_edit_auto_removed_skills: "Auto-removed: {{names}}",
  team_edit_auto_switched_bloodline: "Auto-switched to {{type}} bloodline",
  team_edit_auto_name: "Team {{n}}",
  team_edit_rec_nature_physical: "\u56FA\u6267 PATK+ MATK-",
  team_edit_rec_nature_magical: "\u806A\u660E MATK+ PATK-",
  team_edit_rec_nature_mixed: "\u56FA\u6267 PATK+ MATK-",
  team_edit_rec_nature_none: "\u5766\u7387 DEF+ MATK-",
  team_edit_leader_format: "Leader \xB7 {{name}}",
  team_edit_import_with_warnings: "Import complete (with warnings): {{warnings}}",
  team_edit_no_skill_confirm: "{{names}} have no skills equipped. Save anyway?",
  team_edit_publish: "Publish",
  team_edit_saved: "Saved",
  team_edit_create: "Create",
  team_edit_saving: "Saving\u2026",
  team_edit_magic_label: "Magic",
  team_edit_magic_none: "None",
  team_edit_desc_expand: "Expand",
  team_edit_desc_editor_title: "Edit Description",
  team_edit_desc_edit: "Edit",
  team_edit_desc_preview: "Preview",
  team_edit_done: "Done",
  team_edit_validation_no: "No",
  team_edit_validation_yes_save: "Yes, save",
  team_edit_import_preview_title: "Import Lineup Code",
  team_edit_import_preview_body: "Lineup code detected in clipboard. It will replace the current lineup.",
  team_edit_import_pet_count: "Pets: {{count}}",
  team_edit_import_random_count: "Random slots: {{count}}",
  team_edit_import_magic: "Resonance magic: {{name}}",
  team_edit_import_hint: "Note: item-based nature overrides may cause differences between import and in-game stats",
  team_edit_import_confirm: "Import",
  team_edit_import_success: "Imported {{count}} pets",
  team_edit_publish_confirm_title: "Publish to Lineup Plaza",
  team_edit_publish_confirm_body: "Your team is saved locally and will be shown to other players in the lineup plaza.",
  team_edit_publish_confirm_ok: "Got it",
  team_edit_publish_success: "Published",
  team_edit_publish_success_reward: "Published \xB7 +{{coin}} coins rewarded",
  team_edit_publish_sync_failed: "Saved locally, but plaza sync failed. Try again later.",
  team_edit_publish_sync_failed_reason: "Saved locally, but plaza sync failed: {{msg}}",
  team_edit_update_success: "Updated",
  team_edit_login_guide_title: "Log in to share lineups",
  team_edit_login_guide_body: "Sharing to the plaza requires an account. Without login you can only save locally.",
  team_edit_go_login: "Log in",
  team_list_count: "team(s) (saved locally)",
  team_list_shared_badge: "Shared",
  team_list_publish_failed_badge: "Publish failed",
  team_list_duplicate_family_badge: "Duplicate family",
  team_list_delete: "Delete",
  team_list_create: "New team",
  team_list_scan_entry: "Import from screenshot",
  team_list_search_placeholder: "Search team or member name (pinyin supported)",
  team_list_filter_all: "All",
  team_list_filter_shared: "Shared only",
  team_list_empty: 'No teams yet. Tap "New team" to start.',
  team_list_no_match: "No matching teams",
  team_sync_title: "Team Cloud Sync",
  team_sync_last: "Last sync: {{time}}",
  team_sync_never: "Never synced",
  team_sync_syncing: "Syncing\u2026",
  team_sync_full_upload: "Full upload",
  team_sync_incremental: "Incremental",
  team_sync_restore: "Restore from cloud",
  team_sync_need_login: "Log in to sync teams to the cloud and restore them across devices",
  team_sync_uploaded: "Uploaded {{count}} teams to cloud",
  team_sync_uploaded_one: "Uploaded {{count}} team to cloud",
  team_sync_uploaded_other: "Uploaded {{count}} teams to cloud",
  team_sync_incremental_done: "Incremental sync done: {{upserted}} uploaded, {{deleted}} deleted",
  team_sync_no_changes: "No changes to sync",
  team_sync_upload_failed: "Upload failed. Try again later.",
  team_sync_incremental_failed: "Incremental sync failed. Try again later.",
  team_sync_restore_failed: "Restore failed. Try again later.",
  team_sync_restore_confirm_title: "Restore from Cloud",
  team_sync_restore_confirm_body: "Cloud teams will overwrite ALL local teams. Continue?",
  team_sync_restored: "Restored {{count}} teams from cloud",
  team_sync_restored_one: "Restored {{count}} team from cloud",
  team_sync_restored_other: "Restored {{count}} teams from cloud",
  team_sync_restored_migrated: "Restored {{count}} teams ({{migrated}} migrated across versions)",
  team_sync_restored_migrated_one: "Restored {{count}} team ({{migrated}} migrated across versions)",
  team_sync_restored_migrated_other: "Restored {{count}} teams ({{migrated}} migrated across versions)",
  team_sync_restored_skipped: "Restored {{count}} ({{migrated}} migrated); {{skipped}} skipped due to pack incompatibility",
  team_sync_restored_skipped_one: "Restored {{count}} ({{migrated}} migrated); {{skipped}} skipped due to pack incompatibility",
  team_sync_restored_skipped_other: "Restored {{count}} ({{migrated}} migrated); {{skipped}} skipped due to pack incompatibility",
  team_draft_title: "Continue last edit?",
  team_draft_body: "An unsaved team draft was found. Continue editing?",
  team_draft_new: "Start new",
  team_draft_continue: "Continue",
  team_delete_title: "Delete Team",
  team_delete_confirm: 'Delete "{{name}}"?',
  team_shared_delete_title: "Delete Shared Lineup",
  team_shared_delete_body: '"{{name}}" is shared to the plaza. Choose an action:',
  team_shared_unshare: "Unshare",
  team_shared_delete: "Delete lineup",
  team_shared_unshare_done: "Unshared",
  team_shared_unshare_failed: "Unshare failed. Try again later.",
  team_cloud_delete_failed_title: "Cloud Delete Failed",
  team_cloud_delete_failed_body: "The plaza record could not be deleted (possibly a network issue). Delete the local team anyway? The plaza record will remain and can be unshared later from its detail page.",
  team_delete_local_only: "Delete local only",
  team_scan_title: "Lineup Scan",
  team_edit_title: "Edit Team",
  team_new_title: "New Team",
  team_scan_desc: "Upload a screenshot containing a lineup QR code to auto-fill a new team (web supports QR recognition).",
  team_scan_pick: "Choose image",
  team_scan_scanning: "Scanning\u2026",
  team_scan_hint: "Supports QR codes from shared lineup images; you can keep adjusting after import.",
  team_scan_retry: "Try again",
  team_scan_no_qr: "Scan failed: no QR code detected in the image",
  team_scan_qr_not_lineup: "Scan failed: the QR code does not contain a valid lineup code",
  team_scan_decode_failed: "Scan failed: could not decode the lineup code",
  team_scan_result_title: "{{count}} pets recognized",
  team_scan_result_title_one: "{{count}} pet recognized",
  team_scan_result_title_other: "{{count}} pets recognized",
  team_scan_random: "Random pet",
  team_scan_random_with_type: "Random ({{type}})",
  team_scan_result_team_name: "Team name: {{name}}",
  team_scan_result_magic: "Resonance magic: {{name}}",
  team_scan_rescan: "Rescan",
  team_scan_confirm: "Confirm and edit",
  team_scan_default_team_name: "Scanned team",
  team_scan_handoff_done: "Prefilled into the editor",
  tools_lineup_scan: "Lineup Scan",
  tools_lineup_scan_desc: "Build teams from QR screenshots",
  tools_battle_history: "Battle History",
  tools_battle_history_desc: "View past battles and round replays",
  tools_settings: "Settings",
  tools_settings_desc: "Data pack management, server address",
  pet_detail_matchup_neutral: "Even",
  pet_detail_matchup_our_damage: "We deal {{percent}}%",
  pet_detail_matchup_their_damage: "They deal {{percent}}%",
  pet_detail_matchup_hits: " hits",
  pet_detail_matchup_switch_hp: "Switch in {{hp}}% HP",
  pet_detail_back_to_dex: "Back to Dex",
  local_ai_battle_evolution_resolve_failed: "Evolution direction resolve failed",
  calculator_blood_tag: "Bl",
  calculator_fallback_enemy: "Enemy",
  calculator_fallback_ally: "Ally",
  online_battle_log_ws_closed: "Connection closed",
  online_battle_log_ws_error: "Connection error",
  online_battle_log_opponent_joined: "Opponent joined: {{name}}",
  online_battle_log_opponent_confirmed: "Opponent confirmed lead-off",
  online_battle_log_battle_start: "Battle started! Turn {{turn}}",
  online_battle_log_turn_end: "Turn {{turn}} ended",
  online_battle_log_choose_switch: "Choose a jini to switch in ({{reason}})",
  online_battle_log_choose_evolution: "Choose evolution direction",
  online_battle_log_match_end: "Match ended: {{reason}}",
  online_battle_log_report_success: "Reported (match_id={{matchId}})",
  online_battle_log_report_failed: "Report failed",
  online_battle_log_report_queued: "Report failed, queued for retry",
  online_battle_log_starter_confirmed: "Lead-off confirmed",
  online_battle_log_use_skill: "Used skill: {{skillId}}",
  online_battle_log_switch_pet: "Switched jini ({{petId}})",
  online_battle_log_evolution_chosen: "Evolution direction chosen",
  online_battle_log_forfeited: "Forfeited",
  local_ai_battle_pet_fainted: "(fainted)",
  local_ai_battle_hp_percent: "({{percent}}%)",
  pet_compare_remove: "Remove",
  self_battle_lineup_code_import: "Lineup code import",
  self_battle_turn_unit: "turns",
  plaza_lineup_tag_balance: "Balanced",
  plaza_lineup_tag_system: "System",
  plaza_lineup_tag_research: "Research",
  plaza_lineup_tag_original: "Original",
  plaza_lineup_tag_repost: "Repost",
  msg_settings_follower_receive: "Receive",
  analytics_usage_count_unit: "uses",
  analytics_win_count_unit: "W ",
  analytics_loss_count_unit: "L",
  ai_battle_ready_position: "Position {{n}}",
  term_glossary_tab_imprint: "Imprint",
  term_glossary_tab_buff: "Buff",
  term_glossary_tab_debuff: "Debuff",
  term_glossary_tab_weather: "Weather",
  term_glossary_tab_other: "Other",
  edit_profile_unnamed_user: "Unnamed User",
  game_term_jini: "Jini",
  game_term_jinies: "Jinies",
  game_term_roco: "Roco",
  game_term_rocos: "Rocos",
  game_term_carosia: "Carosia",
  game_term_class: "Class",
  game_term_matchup: "Matchup",
  game_term_lineup: "Lineup",
  game_term_party: "Party",
  game_term_lead_off: "Lead-off",
  game_term_bloodline: "Bloodline",
  game_term_catch: "Catch",
  game_term_train: "Train",
  game_term_turn_based: "Turn-based",
  pet_config_share_header: "Community Builds",
  pet_config_share_desc: "Shared training builds from community players",
  pet_config_lineup_header: "Lineups with this pet",
  pet_config_lineup_desc: "Shared lineups from community players",
  pet_config_login_hint: "Log in to view player shares",
  pet_config_empty_training: "No shared builds for this pet yet",
  pet_config_empty_lineup: "No public lineups include this pet",
  pet_config_load_failed: "Failed to load, please retry later",
  pet_config_loading: "Loading\u2026",
  pet_config_like: "Likes",
  pet_config_comment: "Comments",
  pet_config_extract_header: "Lineup Extracts",
  pet_config_extract_desc: "Pet builds extracted from public lineups (computed server-side)",
  pet_config_extract_empty: "No public lineups contain this pet",
  pet_config_source_lineup: "Source lineup",
  pet_config_bloodline_leader: "Leader bloodline",
  pet_config_bloodline_type: "{{element}} bloodline",
  pet_config_bloodline_none: "No bloodline",
  pet_config_battle_data_header: "Battle Data",
  pet_config_battle_data_desc_builds: "Pet builds from local battle records (AI / PvP / assistant)",
  pet_config_battle_data_desc_lineups: "Lineups from local battle records (may be incomplete, for reference only)",
  pet_config_battle_data_empty: "No local battle records with this pet yet",
  pet_config_battle_source_ai: "AI Battle",
  pet_config_battle_source_human: "PvP Battle",
  pet_config_battle_source_assistant: "Battle Assistant",
  pet_config_battle_source_manual: "Manual Record",
  pet_config_battle_result_win: "Win",
  pet_config_battle_result_loss: "Loss",
  pet_config_battle_result_draw: "Draw",
  pet_config_battle_chip_nature: "Nature: {{value}}",
  pet_config_battle_chip_trait: "Trait: {{value}}",
  pet_config_battle_chip_bloodline_leader: "Bloodline: Leader",
  pet_config_battle_chip_bloodline_element: "Bloodline: {{element}}",
  pet_config_battle_chip_skills: "Skills: {{skills}}",
  pet_config_battle_my_side: "My Side",
  pet_config_battle_opponent_side: "Opponent",
  pet_config_battle_time_just_now: "Just now",
  pet_config_battle_time_minutes: "{{num}} min ago",
  pet_config_battle_time_hours: "{{num}} h ago",
  pet_config_battle_time_days: "{{num}} d ago",
  data_proposal_my_title: "My Data Proposals",
  data_proposal_submit_title: "Submit Data Correction",
  data_proposal_submit_btn: "Submit Proposal",
  data_proposal_submitting: "Submitting\u2026",
  data_proposal_filter_all: "All",
  data_proposal_filter_pending: "Pending",
  data_proposal_filter_reviewing: "Reviewing",
  data_proposal_filter_approved: "Approved",
  data_proposal_filter_applied: "Applied",
  data_proposal_filter_rejected: "Rejected",
  data_proposal_filter_withdrawn: "Withdrawn",
  data_proposal_status_pending: "Pending",
  data_proposal_status_reviewing: "Reviewing",
  data_proposal_status_approved: "Approved",
  data_proposal_status_applied: "Applied",
  data_proposal_status_rejected: "Rejected",
  data_proposal_status_withdrawn: "Withdrawn",
  data_proposal_target_pet: "Pet",
  data_proposal_target_skill: "Skill",
  data_proposal_target_pet_skill: "Pet Skill",
  data_proposal_target_card_title: "Proposal Target",
  data_proposal_target_form_meta: "Form UID: {{uid}} \xB7 Type: {{type}}",
  data_proposal_target_skill_meta: "Skill ID: {{id}} \xB7 Category: {{category}} \xB7 Element: {{type}}",
  data_proposal_pack_family: "Pack Family",
  data_proposal_pack_version: "Pack Version",
  data_proposal_pack_not_configured: "(not configured)",
  data_proposal_pack_unsupported: "The current data pack does not support proposal submission (missing pack family info). Please upgrade to a schema 4.0 data pack.",
  data_proposal_target_label: "Target Type",
  data_proposal_target_id_label: "Target ID",
  data_proposal_target_id_placeholder: "e.g. skill game_skill_id or pet form_uid",
  data_proposal_field_changes: "Field Changes",
  data_proposal_field_name: "Field",
  data_proposal_old_value: "Old Value",
  data_proposal_new_value: "New Value",
  data_proposal_add_change: "Add Field Change",
  data_proposal_reason: "Reason",
  data_proposal_reason_placeholder: "Explain why this correction is needed (required)",
  data_proposal_source: "Source Reference",
  data_proposal_source_placeholder: "e.g. Bwiki link / in-game screenshot (required)",
  data_proposal_pack: "Pack",
  data_proposal_changes: "changes",
  data_proposal_withdraw: "Withdraw",
  data_proposal_withdraw_confirm: "Withdraw this proposal? This cannot be undone.",
  data_proposal_withdraw_ok: "Proposal withdrawn",
  data_proposal_withdraw_failed: "Withdraw failed (may already be reviewed)",
  data_proposal_review_comment: "Review Comment",
  data_proposal_review_info: "Review Info",
  data_proposal_reviewer: "Reviewer",
  data_proposal_review_time: "Reviewed At",
  data_proposal_applied_info: "Application Info",
  data_proposal_applied_time: "Applied At",
  data_proposal_release_id: "Release ID",
  data_proposal_load_failed: "Failed to load, please retry later",
  data_proposal_empty: 'No proposals yet. Click "Submit Proposal" to start a data correction.',
  data_proposal_submit_empty: "Please fill in target ID, field changes, reason and source reference",
  data_proposal_submit_empty_changes: "Add at least one field change",
  data_proposal_submit_empty_reason: "Please provide a reason for the change",
  data_proposal_submit_empty_source: "Please provide a source reference",
  data_proposal_submit_ok: "Proposal submitted, waiting for review",
  data_proposal_submit_failed: "Submission failed, please retry later",
  lineup_member_view_build: "View pet build",
  plaza_detail_close_build: "Close",
  lineup_member_types: "Types",
  lineup_member_nature: "Nature",
  lineup_member_iv: "IV Boost",
  lineup_member_bloodline: "Bloodline",
  lineup_member_skills: "Skills",
  lineup_member_empty_skill: "Empty",
  lineup_member_ball: "Ball",
  lineup_member_no_build_data: "No build data in snapshot for this pet",
  online_battle_log_reconnected: "Reconnected, battle resumed at turn {{turn}}",
  online_battle_opponent_offline_banner: "Opponent disconnected. They lose by forfeit if not back within {{seconds}}s",
  online_battle_opponent_offline_expired: "Opponent exceeded the reconnect grace period. Awaiting server verdict",
  online_battle_opponent_back_toast: "Opponent is back. Battle continues",
  online_battle_log_opponent_offline: "Opponent disconnected, reconnect grace period started",
  online_battle_log_opponent_back: "Opponent is back",
  challenge_toast_title: "A mysterious opponent challenges you",
  challenge_toast_subtitle: "Accept and start the battle now",
  challenge_toast_expire_seconds: "Challenge expires in {{seconds}}s",
  challenge_toast_accept: "Accept",
  challenge_toast_accepting: "Matching..",
  challenge_toast_ignore: "Ignore",
  challenge_toast_err_no_team: "No battle team available \u2014 create one in Party first",
  challenge_toast_err_no_pet: "Your team has no usable pets",
  challenge_toast_err_accept_failed: "Failed to accept, please retry",
  challenge_toast_err_network: "Network error, please retry",
  challenge_toast_no_more: "Don't show again (re-enable in Settings)",
  post_review_title: "Lineup Review",
  post_review_tag: "From Battle",
  post_review_opponent_prefix: "Opponent lineup",
  post_review_like: "Like this lineup",
  post_review_rating: "Lineup rating",
  post_review_comment_label: "Comment (optional)",
  post_review_comment_hint: "Share your thoughts on this lineup...",
  post_review_submit: "Submit",
  post_review_submitting: "Submitting...",
  post_review_skip: "Skip",
  post_review_success: "Review submitted",
  post_review_err_not_found: "Match record not synced yet, please retry later",
  post_review_err_retry: "Network error, please retry later",
  iv_stat_speed: "Speed",
  iv_stat_attack: "Attack",
  iv_stat_magic_attack: "Magic Atk",
  iv_stat_hp: "HP",
  iv_stat_defense: "Defense",
  iv_stat_magic_defense: "Magic Def",
  iv_title_format: "IVs ({{selected}}/{{max}} selected)",
  iv_hint: "Click a value to select it; click a selected one to remove it. Up to {{max}} can be selected.",
  iv_warning: "Note: use real IV spreads in local teams for accurate battle calculation; when shared to the community, IVs are automatically maxed based on your spread.",
  iv_max_tip: "You can select at most {{max}} IV stats at the same time",
  iv_no_points: "No points",
  team_recommend_effective_value: "Effective Stats ({{value}})",
  team_recommend_reason_weak: "Reason: counters {{types}}",
  team_recommend_reason_cover: "Fill coverage",
  team_recommend_nature: "Nature: {{value}}",
  team_recommend_ivs: "IVs: {{value}}",
  team_recommend_bloodline: "Bloodline: {{value}}",
  team_recommend_skills: "Skills: {{value}}",
  team_recommend_none: "None",
  team_recommend_add: "Add to Team",
  team_recommend_next: "Replace",
  team_recommend_join: ", ",
  team_analysis_empty: "Select a pet first",
  team_analysis_title: "Team Analysis",
  team_analysis_member_count_format: "{{count}} pets",
  team_analysis_member_count_format_one: "{{count}} pet",
  team_analysis_member_count_format_other: "{{count}} pets",
  team_analysis_attack_distribution: "Attack Direction",
  team_analysis_no_attack: "No attack skills",
  team_analysis_dir_physical: "Physical",
  effective_stats_profile_default: "Balanced",
  effective_stats_profile_physical_attack: "Phys. Atk",
  effective_stats_profile_magic_attack: "Mag. Atk",
  effective_stats_profile_physical_defense: "Phys. Def",
  effective_stats_profile_magic_defense: "Mag. Def",
  team_analysis_dir_magical: "Magic",
  team_analysis_dir_mixed: "Mixed",
  team_analysis_weakness: "Weaknesses",
  team_analysis_no_weakness: "No weaknesses",
  team_analysis_fatal: "Easily Countered",
  team_analysis_resistance: "Resistances",
  team_analysis_no_resistance: "No resistances",
  team_analysis_coverage: "Coverage",
  team_analysis_coverage_summary: "Covers {{covered}}/18 \xB7 Super-effective {{super}}/18",
  team_analysis_position_section: "Pet Roles",
  team_analysis_no_position: "No roles yet",
  team_analysis_type_normal: "Normal",
  team_analysis_type_fire: "Fire",
  team_analysis_type_water: "Water",
  team_analysis_type_grass: "Grass",
  team_analysis_type_electric: "Electric",
  team_analysis_type_ice: "Ice",
  team_analysis_type_fighting: "Fighting",
  team_analysis_type_poison: "Poison",
  team_analysis_type_ground: "Ground",
  team_analysis_type_flying: "Flying",
  team_analysis_type_psychic: "Psychic",
  team_analysis_type_bug: "Bug",
  team_analysis_type_rock: "Rock",
  team_analysis_type_ghost: "Ghost",
  team_analysis_type_dragon: "Dragon",
  team_analysis_type_dark: "Dark",
  team_analysis_type_steel: "Steel",
  team_analysis_type_fairy: "Fairy",
  team_analysis_pos_starter: "Lead",
  team_analysis_pos_carry: "Closer",
  team_analysis_pos_interceptor: "Intercept",
  team_analysis_pos_transit: "Pivot",
  team_analysis_pos_support: "Support",
  team_analysis_role_joint_offense: "Offensive Synergy",
  team_analysis_role_joint_defense: "Defensive Synergy",
  team_analysis_ext_control: "Control",
  team_analysis_ext_sweeper: "Cleaner",
  team_analysis_ext_slow_setup: "Slow Setup",
  team_analysis_ext_spiker: "Spiker",
  team_analysis_ext_staller: "Staller",
  team_analysis_ext_trapper: "Trapper",
  team_analysis_ext_interrupter: "Interrupter",
  team_analysis_mark_clear: "Mark Clearing",
  team_analysis_rule_starter: "High base stats (top 30%) or carries counter-status/mark/weather/buff moves",
  team_analysis_rule_carry: "Hard-matched finisher list (13 closers that build on teammates' advantage)",
  team_analysis_rule_interceptor: "Carries stat-clearing/defensive moves with high bulk",
  team_analysis_rule_transit: "Carries switch-out (Detach/Rush/Cover, etc.) or priority moves",
  team_analysis_rule_support: "Buff moves + Drum Pass/Clean Freak, or Spring Bunny/Boost Power energy restore",
  team_analysis_rule_joint_offense: "Adds coverage the closer lacks (non-closer)",
  team_analysis_rule_joint_defense: "Adds resistances the interceptor lacks (non-interceptor)",
  team_analysis_rule_clear: "Carries mark-clearing moves (Dump/Burning Mark/Scavenge, etc.)",
  team_analysis_rule_control: "Carries status/slow/hazard/negative-mark/energy-control moves",
  team_analysis_rule_sweeper: "High speed + high-power priority moves",
  team_analysis_rule_slow_setup: "Carries Wildfire/Overexposure/Light Gather/Water Wave",
  team_analysis_rule_spiker: "Carries Thorn/Thistle marks",
  team_analysis_rule_staller: "Carries hardening/encouraging buffs with high bulk",
  team_analysis_rule_trapper: "Carries Stone Lock/Quicksand (traps cores)",
  team_analysis_rule_interrupter: "Carries interrupt moves (Web data gap, not yet judged)",
  message_shared_back_aria: "Back to Message Center",
  message_shared_go_login: "Go to Login",
  chat_offline: "Reconnecting\u2026",
  chat_ws_disconnected: "Disconnected, reconnecting...",
  contacts_search: "Search",
  contacts_search_cancel: "Cancel Search",
  contacts_login_required: "Contacts are personal data. Log in to view your following list and start chats",
  contacts_load_failed: "Failed to load following list",
  contacts_load_failed_hint: "Network error or service unavailable, please retry",
  contacts_empty: "No users followed yet",
  contacts_count: "{{count}} contacts in total",
  contacts_count_one: "{{count}} contact in total",
  contacts_count_other: "{{count}} contacts in total",
  msg_settings_sync_failed: "Sync failed, settings restored",
  anti_harass_sync_failed: "Sync failed, settings restored",
  notify_quick_reply: "Reply",
  notify_new_message_format: "New message from {{name}}",
  notify_comment_jump_hint: "Open the source content to view this comment",
  notify_login_required: "Log in to view your messages",
  notify_count_format: "{{count}} items in total",
  notify_count_format_one: "{{count}} item in total",
  notify_count_format_other: "{{count}} items in total",
  notify_load_more_failed: "Load failed, tap to retry",
  settings_event_speed: "Event Display Speed",
  settings_event_speed_desc: "Interval between events shown one by one in the turn banner (current: {{label}})",
  settings_event_speed_slow: "Slow (1.2s/event)",
  settings_event_speed_normal: "Normal (0.6s/event)",
  settings_event_speed_fast: "Fast (0.2s/event)",
  online_battle_switch: "Switch",
  online_battle_switch_sheet_title: "Select a pet to switch in",
  online_battle_forced_switch_title: "Select a pet to switch in",
  online_battle_forced_switch_confirm: "Confirm Switch",
  online_battle_team_status_my: "My Team Status",
  online_battle_team_status_enemy: "Enemy Team Status",
  online_battle_pet_info: "Pet Details",
  win_home_battle_section: "Battle",
  win_home_ai_battle_desc: "Local engine vs a random AI team",
  win_home_battle_records_desc: "Local match history & structured battle reports",
  win_home_no_team_guide: "Create a team in the Party tab first",
  win_home_assistant_desc: "Screenshot lineup recognition with overlay AI suggestions",
  win_home_msg_desc: "Interactions, direct messages and official notices",
  win_home_msg_unread_format: "{{count}} unread",
  win_home_msg_unread_format_one: "{{count}} unread",
  win_home_msg_unread_format_other: "{{count}} unread",
  win_home_msg_login_guide: "Sign in to view messages",
  win_home_open_settings: "Open Settings",
  win_overlay_title: "Battle Overlay",
  win_overlay_hide: "Hide",
  win_overlay_my_side: "Mine",
  win_overlay_enemy_side: "Enemy",
  win_overlay_close: "Close",
  win_overlay_lineup_title: "Lead Selection",
  win_overlay_lineup_waiting: "Waiting for recognition\u2026",
  win_overlay_lineup_error: "Recognition failed",
  win_overlay_lineup_error_with_reason: "Recognition failed: {{message}}",
  win_overlay_lineup_my: "Mine",
  win_overlay_lineup_enemy: "Enemy",
  win_overlay_lineup_empty_slot: "Empty",
  win_overlay_lineup_low_confidence: "Low-confidence guess; tap another slot to correct",
  win_overlay_lineup_enemy_hidden: "Enemy lineup hidden",
  win_overlay_lineup_analyze: "Analyze lineup",
  win_overlay_lineup_confirm: "Confirm lead",
  win_overlay_lineup_cancel: "Cancel",
  win_overlay_lineup_ai_advice: "AI advice: {{text}}",
  win_overlay_lineup_confirmed_note: "Lead confirmed",
  win_overlay_lineup_analysis_na: "Analysis unavailable; pick a lead for now",
  win_overlay_who_first_title: "Who goes first?",
  win_overlay_who_first_my_die: "Mine may fall",
  win_overlay_who_first_enemy_die: "Enemy may fall",
  win_overlay_who_first_my: "Mine first",
  win_overlay_who_first_enemy: "Enemy first",
  win_overlay_who_first_selected_note: "Turn-order choice recorded",
  win_overlay_tab_my: "\u2460My damage",
  win_overlay_tab_enemy: "\u2461Enemy setup",
  win_overlay_tab_static: "\u2462Static info",
  win_overlay_tab_advice: "\u2463AI advisor",
  win_overlay_tab_hp: "\u2464HP",
  win_overlay_no_skills_my: "No ally skill data",
  win_overlay_no_skills_enemy: "No enemy skill data",
  win_overlay_skill_trailing: "Power {{power}} \xB7 Cost {{cost}}",
  win_overlay_skill_predicted: "Likely {{dmg}} ({{pct}}%) \xB7 Range {{min}}~{{max}}",
  win_overlay_skill_fixed_trailing: "Corrected damage {{value}}",
  win_overlay_lives: "Lives {{n}}",
  win_overlay_static_empty: "No static info yet (early battle)",
  win_overlay_static_inference: "Enemy build inference",
  win_overlay_static_speed: "Speed line",
  win_overlay_speed_point: "{{side}} {{name}} speed {{speed}}",
  win_overlay_static_best_play: "Our best play",
  win_overlay_advice_thinking: "Analyzing\u2026",
  win_overlay_advice_empty: "AI advice not ready",
  win_overlay_advice_win_rate: "Our win rate {{pct}}%",
  win_overlay_advice_enemy_prediction: "Enemy prediction: {{text}}",
  win_overlay_advice_tendency: "Tendency: {{text}}",
  win_overlay_advice_risk: "Risk: {{text}}",
  win_overlay_hp_source_engine: "Engine",
  win_overlay_hp_source_recognized: "OCR",
  win_overlay_hp_source_manual: "Manual",
  win_overlay_hp_source_pending: "Pending",
  win_overlay_weather_sunny: "Sun",
  win_overlay_weather_rain: "Rain",
  win_overlay_weather_sand: "Sand",
  win_overlay_weather_snow: "Snow",
  win_overlay_phase_battle: "In battle",
  win_overlay_phase_switch: "Awaiting switch",
  win_overlay_phase_skill_reselect: "Awaiting skill reselect",
  win_overlay_phase_evolution: "Awaiting evolution choice",
  win_overlay_phase_finished: "Finished",
  win_overlay_settlement_my_win: "Victory",
  win_overlay_settlement_enemy_win: "Defeat",
  win_overlay_ball_label: "AI",
  win_overlay_end_battle_title: "End battle?",
  win_overlay_end_battle_desc: "Recording will stop for the current battle.",
  win_overlay_end_battle_continue: "Continue",
  win_overlay_end_battle_end: "End",
  win_assistant_capture_window: "Capture target window",
  win_assistant_capture_screen: "Capture full screen",
  win_assistant_capturing: "Capturing\u2026",
  win_assistant_capture_ok: 'Captured "{{title}}"',
  win_assistant_capture_fail: "Capture failed: {{message}}",
  win_assistant_capture_meta: "{{title}} ({{width}}\xD7{{height}})",
  win_assistant_target_process: "Target process name",
  win_assistant_process_saved: "Target process saved: {{process}}",
  win_assistant_hotkey_label: "Screenshot hotkey: {{hotkey}}",
  win_assistant_scan_ocr_note: "Captures are saved to disk and previewed here. OCR region recognition depends on battlefield calibration assets (regions_*.json) and the recognition service; once wired it can recognize both lineups automatically.",
  win_scan_profile_label: "Calibration profile",
  win_scan_entry: "Screenshot recognition",
  win_scan_profile_auto: "Auto profile",
  win_scan_regions_loaded: "Loaded {{file}} ({{count}} regions)",
  win_scan_regions_loaded_one: "Loaded {{file}} ({{count}} region)",
  win_scan_regions_loaded_other: "Loaded {{file}} ({{count}} regions)",
  win_scan_regions_empty: "{{file}} has no regions",
  win_scan_regions_load_fail: "Failed to load calibration profile: {{message}}",
  win_scan_regions_geometry_mismatch: "{{file}} does not match the current capture resolution {{resolution}} (deviation {{deviation}}): ROI ratios may be misaligned and recognition results unreliable; recalibrate for the current resolution",
  win_scan_assets_dir_missing: "assets/config not located automatically (bundled assets in packaged builds are a known gap; run from the repo root during development)",
  win_scan_select_all: "Select all",
  win_scan_select_none: "Clear",
  win_scan_recognize: "Recognize",
  win_scan_recognizing: "Recognizing\u2026 ({{done}}/{{total}})",
  win_scan_no_selection: "Select at least one region first",
  win_scan_source_missing: "Current preview has no local file path; OCR unavailable (use the capture buttons)",
  win_scan_head_index_fail: "Avatar phash index unavailable: {{message}} (avatar regions will fail; text OCR unaffected)",
  win_scan_ocr_note: "Captures are saved and previewed: a battlefield calibration profile (regions_*.json) is matched by resolution, text/number regions go through local OCR (Python+Tesseract), avatar regions use pHash fallback matching; accuracy is bounded by current capabilities.",
  win_scan_template_updated: "Recognition templates updated to v{{version}}, effective on next scan",
  win_banner_turn_advanced: "Banner-driven: turn advanced to {{turn}} ({{mode}})",
  win_banner_mode_both: "both sides ready",
  win_banner_mode_placeholder: "placeholder",
  win_banner_turn_note: "Banner buffer",
  win_banner_degraded: "Mirror degraded: banners misaligned with live battle, advancement stopped",
  win_scan_enemy_matching: "Matching enemy configs\u2026",
  win_scan_enemy_match_title: "Enemy config match (plaza formations)",
  win_scan_enemy_match_empty: "Enemy lineup not visible or no template matched",
  win_scan_enemy_match_entry: "{{name}}: {{detail}} ({{source}})",
  win_scan_enemy_match_src_l1: "team template",
  win_scan_enemy_match_src_l2: "pet top-freq",
  win_scan_enemy_match_src_fallback: "common fallback",
  win_scan_debug_scene: "Scene",
  win_scan_debug_scene_none: "Not detected",
  win_scan_debug_scene_auto: "Auto detect scene",
  win_scan_debug_scene_detecting: "Detecting\u2026",
  win_scan_debug_scene_hint: "Detect scene via skill-bar OCR signals (battle 4/7 skills / lineup selection)",
  win_scan_debug_tier: "Tier",
  win_scan_tier_master_above: "Master+ (enemy visible)",
  win_scan_tier_master_below: "Below Master (enemy hidden)",
  win_scan_tier_unknown: "Unknown",
  win_scan_debug_phase: "Phase",
  win_scan_debug_phase_idle: "Idle",
  win_scan_debug_phase_recognizing: "Recognizing\u2026",
  win_scan_debug_phase_done: "Done",
  win_scan_debug_success: "Regions OK",
  win_scan_field_frame_skip: "Frame unchanged (dHash skip); reused last field result",
  win_scan_field_active: "My active: {{my}}, enemy active: {{enemy}}",
  win_scan_field_roster_slot: "roster #{{num}}",
  win_scan_field_hp: "HP: mine {{my}} / enemy {{enemy}}%",
  win_scan_field_skills: "Skills: {{skills}}",
  win_scan_field_skill_slot: "Skill {{num}}",
  win_scan_field_push: "Push to overlay",
  win_scan_field_push_ok: "Overlay mirror updated",
  win_overlay_lineup_low_confidence_badge: "Low conf",
  win_overlay_lineup_random_slot: "Random",
  win_assistant_auto_started: "Auto recording on",
  win_assistant_auto_stopped: "Auto recording stopped",
  win_assistant_geometry_mismatch: "Capture resolution {{resolution}} does not match any calibration profile (nearest {{file}}, deviation {{deviation}}): recognition paused as unreliable; recalibrate for the current resolution or switch to a resolution already in the calibration list",
  win_assistant_auto_settled: "Battle settled: {{result}}, saved to history",
  win_assistant_auto_result_win: "win",
  win_assistant_auto_result_loss: "loss",
  win_assistant_auto_result_draw: "draw",
  win_assistant_auto_history_failed: "Failed to save battle history: {{message}}",
  win_assistant_auto_state: "Auto record",
  win_assistant_auto_state_on: "Running",
  win_assistant_auto_state_off: "Off",
  win_assistant_auto_toggle: "Toggle auto record (hotkey too)",
  win_assistant_auto_phase: "Phase {{phase}}",
  win_assistant_auto_team_my: "My team",
  win_assistant_auto_team_enemy: "Enemy team",
  win_scan_export_title: "Build team from scan (my lineup)",
  win_scan_export_slot_empty: "(not recognized)",
  win_scan_export_hint: "Check slots to import; names must match the dex, otherwise imported as empty slots.",
  win_scan_export_confirm: "Import to team editor",
  win_scan_export_done: "{{num}} pets imported to team editor",
  win_scan_export_no_match: "No checked slot matched the dex; nothing to import",
  win_assistant_back_to_assistant: "Back to Battle Assistant",
  win_assistant_hotkey_enabled: "Hotkey enabled: {{hotkey}}",
  win_assistant_hotkey_disabled: "Hotkey disabled",
  win_assistant_hotkey_fail: "Hotkey registration failed: {{message}}",
  win_assistant_hotkey_on: "On",
  win_assistant_hotkey_off: "Off",
  win_assistant_onboard_title: "Enable Battle Assistant Overlay",
  win_assistant_onboard_desc: "No system overlay permission needed on desktop: confirm the target process and enable the global screenshot hotkey. The floating ball stays on screen while the app runs \u2014 click it once to auto-track a battle until it ends.",
  win_assistant_onboard_step1: "Confirm target process",
  win_assistant_onboard_step2: "Enable the global screenshot hotkey",
  win_assistant_onboard_step3: "Show the floating ball",
  win_assistant_onboard_process_hint: "Captures the window client area by target game process name",
  win_assistant_onboard_hotkey_hint: "One-key capture of the target window in-game",
  win_assistant_onboard_launch: "Show floating ball",
  win_assistant_onboard_ball_visible: "Floating ball is on screen",
  win_assistant_onboard_ball_missing: "Floating ball not detected \u2014 click the button to show it",
  win_assistant_onboard_ball_hint: "Click the ball once to auto-track a battle to the end; click it again mid-battle to stop",
  win_assistant_onboard_ball_fail: "Failed to show the floating ball: {{message}}",
  win_assistant_onboard_done: "Done",
  win_assistant_onboard_finished_title: "Setup complete",
  win_assistant_onboard_finished_hint: "Click the floating ball on the right edge to start tracking; click it again to stop",
  win_gateway_group: "Server / Gateway",
  win_gateway_desc: "Configure the platform server to enable online battles, messaging and other online services; offline mode keeps working without it.",
  win_gateway_status_label: "Status",
  win_gateway_status_configured: "Connected: {{url}}",
  win_gateway_status_not_configured: "Not configured (offline mode, local data available)",
  win_gateway_status_probing: "Probing\u2026",
  win_gateway_status_online: "Connected {{url}} ({{latency}}ms)",
  win_gateway_status_offline: "Cannot reach {{url}} (offline mode, local data available)",
  win_gateway_url_label: "Server address",
  win_gateway_url_placeholder: "e.g. https://loyshowdown.com",
  win_gateway_apply: "Apply",
  win_gateway_applied: "Server configuration applied: {{url}}",
  win_gateway_test: "Test connection",
  win_gateway_testing: "Testing\u2026",
  win_gateway_test_ok: "Connected ({{latency}} ms)",
  win_gateway_test_fail: "Connection failed: {{message}}",
  win_gateway_invalid_url: "Invalid address: must be a full URL starting with http(s)://",
  win_gateway_disconnect: "Disconnect",
  win_gateway_disconnected: "Disconnected; back to offline mode",
  win_gateway_retest: "Retest",
  win_gateway_retesting: "Retesting\u2026",
  win_gateway_offline_hint: "Cannot reach the server; check the address or retest",
  win_assistant_hotkey_toggle_desc: "When enabled, press the shortcut to capture the target game window instantly",
  win_assistant_hotkey_combo: "Shortcut combo",
  win_assistant_hotkey_modify: "Change",
  win_assistant_hotkey_record_title: "Record shortcut",
  win_assistant_hotkey_record_hint: "Press a shortcut combo (e.g. Ctrl+Shift+F9)\u2026",
  win_assistant_hotkey_record_captured: "Captured: save now, or press another combo",
  win_assistant_hotkey_record_need_modifier: "At least one modifier key (Ctrl/Alt/Shift/Win) is required",
  win_assistant_hotkey_record_cancel: "Cancel",
  win_assistant_hotkey_record_reset: "Reset",
  win_assistant_hotkey_record_save: "Save",
  win_daily_coins_toast: "Daily login reward +{{amount}} Loy Coins",
  article_detail_report_todo: "Reporting is coming soon",
  temp_lineup_empty_hint: "Tap the + button at the bottom right to add pets",
  temp_lineup_clear: "Clear",
  temp_lineup_go_edit: "Edit",
  temp_lineup_pin: "Pin panel",
  temp_lineup_unpin: "Unpin",
  temp_lineup_close: "Close",
  temp_lineup_added: "{{name}} added to the temp lineup",
  temp_lineup_manage_label: "Temp lineup",
  evolution_view_detail: "View details",
  evolution_full_title: "Full evolution chain",
  pet_data_detail_title: "Pet Data",
  pet_data_detail_not_found: "No data found for this pet",
  pet_data_detail_tier_insufficient: "Insufficient data",
  pet_data_detail_stat_usage: "Times used",
  pet_data_detail_stat_winrate: "Win rate",
  pet_data_detail_stat_record: "Wins/Losses",
  pet_data_detail_stat_share: "Usage rate",
  pet_data_detail_matchup_title: "Matchup win rate",
  pet_data_detail_matchup_season: "Season",
  pet_data_detail_matchup_asc: "Ascending",
  pet_data_detail_matchup_desc: "Descending",
  pet_data_detail_matchup_empty: "Not enough samples (requires 3+ encounters to rank)",
  pet_data_detail_matchup_failed: "Failed to load matchup win rates",
  pet_data_detail_teammates: "Common teammates",
  pet_data_detail_formations: "Popular lineups with {{name}}",
  pet_data_detail_formations_empty: "No lineup data containing {{name}} yet",
  pet_data_detail_group_online_format: "Online {{num}}%",
  pet_data_detail_group_assist_format: "Assistant {{num}}%",
  pet_data_detail_group_matches_format: "{{num}} battles",
  pet_data_detail_group_matches_detail_format: "{{num}} battles \xB7 {{parts}}",
  pet_data_detail_cooccurrence_format: "{{num}} times ({{percent}}%)",
  pet_data_detail_usage_count_format: "{{num}} uses",
  pet_form_select_title_default: "Select Pet (Enemy Lineup)",
  pet_form_select_title_format: "Select Form \xB7 {{name}}",
  pet_form_search_family: "Search pet name",
  pet_form_search_form: "Search form name / type",
  pet_form_empty_family: "No matching pets",
  pet_form_empty_form: "No matching forms",
  pet_form_back: "\u2190 Back to pet selection",
  pet_form_row_stats_format: "{{speed}} \xB7 Base stats {{total}}",
  pet_form_count_format: "{{num}} forms",
  eval_detail_title: "Overall Evaluation",
  eval_detail_not_found: "No evaluation data for this pet",
  eval_detail_not_found_hint: "Evaluations only cover final-stage forms; open from the evaluation ranking",
  eval_detail_five_dims: "Five Stats",
  eval_detail_durability: "Durability Score",
  eval_detail_phys_durability: "Physical Durability",
  eval_detail_magi_durability: "Magic Durability",
  eval_detail_points: "pts",
  eval_detail_raw_score: "Raw score {{value}}",
  eval_detail_tab_solo: "Solo",
  eval_detail_tab_teammate: "With teammates",
  eval_detail_dim_phys_atk: "Attack",
  eval_detail_dim_magi_atk: "Magic Atk",
  eval_detail_dim_phys_def: "Defense",
  eval_detail_dim_magi_def: "Magic Def",
  eval_detail_dim_speed: "Speed",
  eval_detail_phys_output: "Physical Output",
  eval_detail_magi_output: "Magic Output",
  eval_detail_teammate: "Teammate {{name}}",
  eval_detail_final_score: "Overall score {{value}}",
  eval_detail_best_nature: "Best nature: {{name}}",
  eval_detail_turns: "Turns",
  eval_detail_total_damage: "Total damage",
  eval_detail_kills: "KOs",
  eval_detail_turn_header: "Turn {{turn}} \xB7 Total damage {{damage}} \xB7 KOs {{kills}}",
  eval_detail_path_empty: "No action path data yet",
  pet_detail_evaluation_rank: "Evaluation Ranking",
  pet_detail_evaluation_detail: "Details",
  team_share_title: "Share Lineup",
  team_share_close: "Close",
  team_share_creating: "Generating share image\u2026",
  team_share_render_failed: "Failed to generate share image, please retry",
  team_share_hint: 'Tap "Download image" to save it; others can scan the QR code or import the image to get the same lineup',
  team_share_download: "Download image",
  team_share_accent_color: "Accent color",
  team_share_download_done: "Share image saved",
  team_share_download_failed: "Failed to generate image, please retry",
  team_share_copy_code: "Copy lineup code",
  team_share_code_copied: "Lineup code copied \u2014 paste it to share with other players",
  team_share_code_generating: "Generating lineup code, please wait and retry",
  team_scan_paste: "Paste clipboard image",
  team_scan_paste_empty: "No image in clipboard",
  team_scan_warnings_title: "Recognition warnings ({{num}})",
  team_scan_unrecognized: "Unrecognized",
  team_scan_confidence: "Confidence",
  team_scan_skill_count: "{{num}} skills",
  calculator_expected_damage: "Expected damage {{damage}} ({{percent}}% HP)",
  calculator_non_damage_skill: "Non-attacking move",
  web_session_expired_toast: "Your session has expired, please sign in again",
  web_tester_permission_toast: "Test permission granted: Data Hub insights, Battle Assistant and other beta features are unlocked",
  web_email_bind_reminder_toast: "Please bind your email soon: it will become a login credential. Go to Settings to bind.",
  self_battle_panel_title: "{{side}} actions ({{pet}})",
  self_battle_action_skill: "Skill",
  self_battle_action_switch: "Switch",
  self_battle_resonance: "Resonance",
  self_battle_resonance_on: "Resonance (on)",
  self_battle_skill_power_cost: "PWR {{power}} \xB7 COST {{cost}}",
  self_battle_skill_cost_drop: "PWR {{power}} \xB7 COST {{from}}\u2192{{to}}",
  self_battle_advice_empty: "Engine gave no suggestion (no legal action)",
  self_battle_choice_light: "Light",
  self_battle_choice_dark: "Dark",
  self_battle_choice_light_desc: "Light branch effect",
  self_battle_choice_dark_desc: "Dark branch effect",
  self_battle_switch_target: "{{name}} HP {{hp}}/{{max}}",
  self_battle_no_switch: "No pet available to switch in",
  self_battle_stat_attack: "Atk",
  self_battle_stat_magic_attack: "Sp.Atk",
  self_battle_stat_defense: "Def",
  self_battle_stat_magic_defense: "Sp.Def",
  self_battle_stat_speed: "Speed",
  self_battle_stats_title: "Base Stats",
  self_battle_stats_type_header: "Type",
  self_battle_permanent_suffix: " (permanent)",
  self_battle_ov_power: "PWR{{v}}",
  self_battle_ov_cost: "COST{{v}}",
  self_battle_ov_hits: "HITS{{v}}",
  self_battle_moe: "Charm\xD7{{num}}",
  self_battle_priority: "Pri{{v}}",
  self_battle_no_effects: "No effects",
  self_battle_effects_title: "Effects Overview",
  self_battle_log_title: "Turn Log",
  self_battle_log_empty: "Run a turn to see resolution details here",
  self_battle_log_pre: "Opening",
  self_battle_turn_n: "Turn {{num}}",
  self_battle_log_count: "{{num}} log lines",
  self_battle_ai_advisor: "\u{1F916} AI Advisor",
  self_battle_ai_analyzing: "\u{1F916} Analyzing\u2026",
  self_battle_export: "\u{1F4CB} Export",
  self_battle_replay: "\u23EA Replay",
  self_battle_log_select: "\u2610 Select log",
  self_battle_log_select_done: "\u2611 Done selecting",
  self_battle_reset: "\u21BB Reset",
  self_battle_bug_report: "\u{1F41E} Bug report",
  self_battle_replaying_suffix: " (replay)",
  self_battle_weather_label: "Weather: {{weather}}",
  self_battle_weather_none: "No weather",
  self_battle_weather_snow: "Snow",
  self_battle_weather_sandstorm: "Sandstorm",
  self_battle_weather_rain: "Rain",
  self_battle_weather_thunder: "Thunder",
  self_battle_home_label: "Home: {{side}}",
  self_battle_home_unset: "Unset",
  self_battle_lives_line: "Team 1 lives: {{l1}} | Team 2 lives: {{l2}}",
  self_battle_result_winner: "Battle over! Winner: {{side}}",
  self_battle_result_draw: "Battle over! Draw",
  self_battle_side_lives: "{{side}} (life tokens {{lives}})",
  self_battle_no_active_pet: "{{side}} has no active pet",
  self_battle_roster_title: "On-field lineup",
  self_battle_execute: "Run turn",
  self_battle_await_import: "Lineup pending import",
  self_battle_magic_title: "Resonance magic: {{name}}",
  self_battle_magic_configured: "Resonance magic configured",
  self_battle_import_placeholder: "Paste {{side}} lineup code..",
  self_battle_importing: "Importing\u2026",
  self_battle_import_both: "Import both lineup codes",
  self_battle_pick_from_saved: "Pick from saved teams",
  self_battle_pick_team: "{{side}} lineup",
  self_battle_quick_fill: "\u26A1 Quick fill",
  self_battle_quick_fill_hint: "Use both lineups from the last battle",
  self_battle_home_side: "Home side",
  self_battle_home_side_hint: "The home side resolves traits and status effects first at the end of each turn",
  self_battle_replay_last_turns: "Replay last battle (read-only \xB7 {{num}} turns)",
  self_battle_replay_last: "Replay last battle (read-only)",
  self_battle_start: "Start battle",
  self_battle_starter_title: "{{side}} starter",
  self_battle_starter_stats: "HP {{hp}} \xB7 SPD {{speed}}",
  self_battle_trait_prefix: "Trait: {{name}}",
  self_battle_confirm_starter: "Confirm starters and start",
  self_battle_no_saved_teams: "No saved teams yet \u2014 create one on the Teams page first",
  self_battle_team_slot_count: "{{name}} ({{num}}/6)",
  battle_view_preemptive: "Pre{{v}}",
  battle_view_moe_badge: "Charm\xD7{{num}}",
  battle_view_evolution_chain: "Evolution chain",
  battle_view_concealed: "Hidden",
  battle_view_disguised: "Disguised",
  battle_view_natural_round: "Natural round {{num}}",
  battle_view_weather_label: "Weather {{weather}}",
  battle_view_weather_left: " ({{num}} turns left)",
  battle_view_devotion: "Devotion\xB7{{label}}\xD7{{num}}",
  battle_view_resonance_left: "Resonance left: {{num}}",
  battle_view_resonance_cooldown: "Resonance cooldown: {{num}} turns",
  battle_view_nature: "Nature {{name}}",
  battle_view_trait: "Trait {{name}}",
  battle_view_home: "Home",
  battle_view_away: "Away",
  battle_view_fainted_paren: " (fainted)",
  battle_view_energy: "Energy {{num}}/{{cap}}",
  battle_view_hp_percent: "HP {{hp}} / {{max}} ({{pct}}%)",
  battle_view_fainted: "Fainted",
  battle_view_in_battle: "In battle",
  enemy_profile_archetype_speedControl: "Speed control",
  enemy_profile_archetype_stall: "Stall",
  enemy_profile_archetype_weather: "Weather",
  enemy_profile_archetype_balanced: "Balanced",
  enemy_profile_role_sweeper: "Sweeper",
  enemy_profile_role_wall: "Wall",
  enemy_profile_role_support: "Support",
  enemy_profile_role_pivot: "Pivot",
  enemy_profile_loading: "Matching enemy lineup templates...",
  enemy_profile_not_indexed: "This enemy lineup is not yet indexed in the community template library",
  enemy_profile_title: "Enemy lineup strategic profile",
  enemy_profile_archetype_label: "Archetype",
  enemy_profile_threat_title: "Threat priority",
  enemy_profile_roles_title: "Key roles",
  enemy_profile_lead_title: "Lead tendency (community data)",
  enemy_profile_source: "Source: community lineup template library",
  data_proposal_field_description: "Description",
  data_proposal_field_primary_type: "Primary type",
  data_proposal_field_secondary_type: "Secondary type",
  data_proposal_field_hp: "Base HP",
  data_proposal_field_attack: "Base Attack",
  data_proposal_field_magic_attack: "Base Sp.Atk",
  data_proposal_field_defense: "Base Defense",
  data_proposal_field_magic_defense: "Base Sp.Def",
  data_proposal_field_speed: "Base Speed",
  data_proposal_field_trait_name: "Trait name",
  data_proposal_field_trait_description: "Trait description",
  data_proposal_field_sprite_url: "Sprite URL",
  data_proposal_field_icon_url: "Icon URL",
  data_proposal_field_bwiki_link: "Bwiki link",
  data_proposal_field_evolve_level: "Evolution level",
  data_proposal_field_evolve_condition: "Evolution condition",
  data_proposal_field_type: "Type",
  data_proposal_field_category: "Category",
  data_proposal_field_usage: "Usage",
  data_proposal_field_cost_base: "Base energy cost",
  data_proposal_field_cost_turn_reduction: "Energy cost reduction per turn",
  data_proposal_field_power_value: "Power value",
  data_proposal_field_power_description: "Power description",
  data_proposal_field_max_hits: "Max hits",
  data_proposal_field_priority: "Priority level",
  data_proposal_field_skill_description: "Skill description",
  data_proposal_field_defense_damage_reduction: "Damage reduction ratio",
  data_proposal_field_counter_type: "Counter type",
  data_proposal_field_counter_damage_multiplier: "Counter damage multiplier",
  data_proposal_field_has_effects: "Has additional effects",
  data_proposal_field_transmission: "Transmission",
  data_proposal_field_is_combo: "Is combo",
  data_proposal_field_is_interrupt: "Is interrupt",
  data_proposal_field_is_charge_skill: "Is charge skill",
  data_proposal_target_missing: "No local data matched this target; the old value is left empty (verified by reviewers after submission).",
  data_proposal_field_changes_hint: " (field names are limited to the proposal set; identity fields cannot be modified)",
  data_proposal_old_value_title: "The old value is derived from local target data and cannot be edited",
  common_resend_code: "Resend",
  common_go_login: "Go to login",
  common_delete: "Delete",
  back_to_top: "Back to top",
  common_edit: "Edit",
  common_sending: "Sending...",
  common_blocked_toast: "Added to blacklist",
  common_operation_failed: "Operation failed. Please try again later.",
  common_delete_failed: "Delete failed. Please try again later.",
  common_copy_failed: "Copy failed. Please try again.",
  common_draft_badge: "Draft",
  common_clipboard_copy_manual_title: "Copy failed \u2014 please copy manually",
  common_clipboard_copy_manual_desc: "Your browser blocked automatic copying. Select the text below and press Ctrl+C to copy it:",
  common_clipboard_paste_title: "Paste content",
  common_clipboard_paste_desc: "Your browser blocked automatic reading. Click the box and press Ctrl+V to paste:",
  comment_delete_aria: "Delete this comment",
  comment_replying_prefix: "Replying to @{{name}}",
  comment_reply_placeholder: "Reply to @{{name}}...",
  comment_cancel_reply_aria: "Cancel reply",
  comment_reply_count: "{{num}} replies",
  comment_block_confirm: "After blocking {{name}}, their lineups will no longer appear in the Plaza.\n\nBlock this user?",
  comment_view_reply_title: "View reply",
  comment_thread_title: "Replies",
  dex_comment_block_confirm: "Add {{name}} to your blacklist?",
  dex_comment_unknown_user: "Unknown user",
  dex_comment_input_placeholder: "Write a comment...",
  dex_comment_loading: "Loading comments...",
  dex_comment_empty: "No comments yet. Be the first!",
  dex_comment_send_failed: "Failed to send your comment. Please try again later.",
  interaction_login_confirm: 'Log in to {{action}}.\n\nAnonymous visitors can browse {{target}}; {{action}} requires an account.\n\nTap "Confirm" to log in.',
  interaction_action_comment: "comment",
  interaction_action_like: "like",
  interaction_action_dislike: "dislike",
  interaction_action_reply: "reply",
  interaction_action_report: "report",
  interaction_action_block: "block",
  interaction_target_comments: "comments",
  interaction_target_article: "article details",
  interaction_target_comment_thread: "comment details",
  interaction_target_lineup: "lineup details",
  thread_load_failed: "Failed to load comments",
  thread_not_found: "Comment not found",
  thread_not_found_hint: "This comment may have been deleted",
  thread_no_replies: "No replies yet. Be the first!",
  thread_reply_placeholder: "Write a reply...",
  article_share_copied: "Article link copied. Share it with your friends!",
  article_share_title_attr: "Copy link to share",
  article_edit_title_attr: "Edit article",
  article_delete_title_attr: "Delete article",
  article_delete_confirm: "Delete this article? This cannot be undone.",
  article_deleted_toast: "Article deleted",
  self_combat_resonance_confirm: "Use the resonance magic? It will be executed automatically this turn.",
  self_combat_resonance_title: "Resonance Magic",
  bug_report_category_label: "Category",
  bug_report_category_skill_effect: "Skill Effect Bug",
  bug_report_category_damage_calculation: "Damage Calculation Error",
  bug_report_category_status_effect: "Status Effect Bug",
  bug_report_category_trait_trigger: "Trait Trigger Bug",
  bug_report_category_combo_transmission: "Combo/Transmission Bug",
  bug_report_category_defense_response: "Defense/Response Bug",
  bug_report_category_other: "Other",
  bug_report_submitted_title: "Submitted",
  bug_report_copied_title: "Copied to Clipboard",
  bug_report_copied_server_fail: "Server submission failed. Content copied \u2014 please paste it to the developer",
  bug_report_clipboard_unavailable: "Submission failed and clipboard unavailable. Please try again",
  bug_report_copied_not_logged_in: "Server submission requires login. Please paste the content to the developer; a screenshot would help locate the issue",
  bug_report_copy_failed: "Copy failed (clipboard may not be authorized in this browser). Please try again",
  bug_report_clip_header: "[Bug Report]",
  bug_report_clip_category: "Category: ",
  bug_report_clip_desc: "Description: ",
  bug_report_clip_snapshot: "--- Battle Snapshot ---",
  pet_sort_field_pokedex: "Dex No.",
  pet_sort_field_name: "Name",
  pet_sort_field_stat_total: "Base Stat Total",
  pet_sort_field_hp: "HP",
  pet_sort_field_attack: "Atk",
  pet_sort_field_magic_attack: "SpA",
  pet_sort_field_defense: "Def",
  pet_sort_field_magic_defense: "SpD",
  pet_sort_field_speed: "Spe",
  pet_sort_field_effective_balance: "Eff\xB7Balanced",
  pet_sort_field_effective_attack: "Eff\xB7Atk",
  pet_sort_field_effective_magic_attack: "Eff\xB7SpA",
  pet_sort_field_effective_defense: "Eff\xB7Def",
  pet_sort_field_effective_magic_defense: "Eff\xB7SpD",
  pet_sort_field_star_value: "Star Value",
  pet_sort_field_review_price: "Coins",
  pet_list_sort_asc: "Ascending",
  pet_list_sort_desc: "Descending",
  pet_list_full_match: "All Matched",
  pet_list_partial_match: "Matched {{matched}}/{{total}}",
  pet_list_group_no_match: "No matches",
  pet_list_full_match_keywords: "All Matched ({{count}} keywords)",
  pet_list_full_match_keywords_one: "All Matched ({{count}} keyword)",
  pet_list_full_match_keywords_other: "All Matched ({{count}} keywords)",
  pet_list_partial_match_keywords: "Matched {{matched}}/{{total}} keywords",
  pet_list_form_count: "{{count}} forms",
  pet_list_form_count_one: "{{count}} form",
  pet_list_form_count_other: "{{count}} forms",
  pet_list_hit_prefix: " | Hit: ",
  pet_list_multi_keywords: "Multi-filter: {{count}} keywords",
  pet_list_multi_keywords_one: "Multi-filter: {{count}} keyword",
  pet_list_multi_keywords_other: "Multi-filter: {{count}} keywords",
  pet_list_family_count: "{{filtered}} / {{total}} families",
  pet_list_condition_filter: "Advanced Search",
  pet_list_clear_filter: "Clear Filters",
  pet_list_load_failed_detail: "Failed to load: {{reason}}",
  pet_list_stat_star_value: "Star Value {{value}}",
  pet_list_stat_review_price: "Coins {{value}}",
  legal_privacy_web_title_1: "I. Who We Are",
  legal_privacy_web_title_2: "II. Account & Login Information (Business Necessary)",
  legal_privacy_web_title_3: "III. Battle Data Upload (With Your Separate Consent)",
  legal_privacy_web_title_4: "IV. Data Storage & Sharing",
  legal_privacy_web_title_5: "V. Your Rights",
  legal_privacy_web_title_6: "VI. Minor Protection",
  legal_privacy_web_title_7: "VII. Policy Changes",
  legal_privacy_web_body_1: 'This Privacy Policy applies to the Loy Showdown web version (hereinafter "the Website"). Operator: [Operator Name]; Contact Email: [Privacy Contact Email]',
  legal_privacy_web_body_2: "To provide web account features, we collect and process: username, password, email (registration/login, encrypted transmission to our own servers); login token (session maintenance, stored in your browser localStorage, cleared upon logout):",
  legal_privacy_web_body_3: "Online battle results (win/loss, rating/turns, team snapshots) are contractually necessary for ranked play, leaderboards, and rating services, and are uploaded to the server.\nAnonymized battle statistics and per-turn decision data are uploaded only after you consent to this policy (separate opt-in at registration), used for battle analytics and AI training:\n\xB7 Anonymized statistics: pet usage and win/loss (no personally identifiable fields)\n\xB7 Per-turn decision data: choices and battle events each turn, plus 312-dimensional battle state features\n\xB7 Local battles (local AI self-play) are encoded on-device; online battles are encoded by the server each turn and sent back with turn results\n\xB7 Offline core subset: seed data (pets/skills/type chart/terms/evaluations) ships with the app, no network needed\n\xB7 All uploaded in anonymized form (base64 numeric vectors, no pet/skill name text)\nYou may withdraw consent on this page at any time; uploads stop immediately upon withdrawal",
  legal_privacy_web_body_4: "Account data is stored on our own servers. We do not sell your personal information to advertisers and have no third-party analytics or tracking; we do not share your personal information except as required by law or with your consent.",
  legal_privacy_web_body_5: 'You have the right to access, correct, and delete your information and to delete your account, exercisable via the settings page or contact email. The token in browser localStorage can be cleared anytime via "Log Out".',
  legal_privacy_web_body_6: "We do not intentionally collect personal information from minors; if accidental collection is discovered, it will be promptly deleted. Users under 18 should use this service under guardian supervision.",
  legal_privacy_web_body_7: "We may revise this policy from time to time. Major changes will be announced on the website. The effective date is noted at the top of this policy.",
  legal_privacy_web_consent_title: "Battle Data Upload Consent",
  legal_privacy_web_status_syncing: "Syncing consent status",
  legal_privacy_web_status_consented: "Current status: Consented (anonymized statistics and per-turn data uploaded)",
  legal_privacy_web_status_not_consented: "Current status: Not consented (battle data will not be uploaded)",
  legal_privacy_web_processing: "Processing\u2026",
  evaluation_load_failed: "Failed to load evaluation data",
  evaluation_rule_title: "Evaluation Rules",
  evaluation_rule_body: '[Data Source]\nEvaluation results are computed offline on the development machine and recalculated on major version updates; the client only reads and displays them, costing no runtime resources.\n\n[Method (v2 Real Battles)]\nEach pet fights a "baseline pet" in a standard environment: both sides are driven by the AI advisor (MCTS), fully simulating real battle turns.\n\xB7 Output: fights the baseline with a physical/magic skill; score = average output per turn\n\xB7 Durability: takes single-type damage from the baseline without attacking; score = turns survived before fainting\n\xB7 Teammate: main attacker + candidate ally in a 2v1 battle against the baseline\n\n[Five Dimensions]\n\xB7 Physical / Magic output: percentile score (normalized across all forms)\n\xB7 Physical / Magic durability: percentile score (turns survived against the matching attack)\n\xB7 Speed: percentile score (speed stat normalized at max level, max IVs, best nature)\n\n[Why Do Some Pets Appear Multiple Times?]\nEvaluations are computed per form; different top-stage forms of a multi-form pet are evaluated independently, so each appears on the board once per form.',
  evaluation_empty: "Evaluation data not yet generated",
  evaluation_empty_hint: "Pet evaluation data is computed offline on the development machine at major version updates.",
  md_tab_pet: "Pets",
  md_tab_skill: "Skills",
  md_tab_type: "Types",
  md_tab_bloodline: "Bloodlines",
  md_tab_magic: "Magic",
  md_tab_trait: "Traits",
  md_back_to_pets: "\u2190 Back to pet list",
  md_search_pets: "Search pets",
  md_search_skills: "Search skills",
  md_form_count: "{{count}} forms",
  md_form_count_one: "{{count}} form",
  md_form_count_other: "{{count}} forms",
  md_bloodline_leader: "Leader Bloodline",
  md_bloodline_type: "{{label}} Bloodline",
  md_no_magic_data: "No resonance magic data",
  md_no_trait_data: "No trait data",
  md_form_leader_named: "{{name}} ({{form}} \xB7 Leader)",
  md_form_leader: "{{name}} (Leader)",
  md_form_named: "{{name}} ({{form}})",
  md_edit: "Edit",
  md_preview: "Preview",
  md_tip_heading: "# Heading",
  md_tip_bold: "**Bold**",
  md_tip_italic: "*Italic*",
  md_tip_code: "`Code`",
  md_tip_strike: "~~Strikethrough~~",
  md_tip_list: "- Bulleted list",
  md_tip_quote: "> Quote",
  md_tip_link: "[Text](URL) Insert link",
  md_tip_resource: "Insert resource reference (pets/skills/types/bloodlines/magic/traits)",
  md_sample_bold: "bold text",
  md_sample_italic: "italic text",
  md_sample_code: "code",
  md_sample_strike: "strikethrough",
  md_link: "Link",
  md_resource: "Resource",
  md_insert_link_title: "Insert Link",
  md_link_text_placeholder: "Display text (blank = use selection)",
  md_link_url_placeholder: "Link URL (https://\u2026)",
  md_insert: "Insert",
  md_link_default_text: "link text",
  md_preview_empty: "(empty)",
  md_candidates_prefix: "Referenceable: ",
  md_candidate_set_ref: "Set as {{kind}} reference",
  ai_advice_title: "AI Advisor Advice",
  ai_advice_summary: "Situation \xB7 R{{turn}}",
  ai_advice_recommendation: "Recommendation",
  ai_advice_action_winrate: "Action Win Rates (MCTS)",
  ai_advice_gto: "GTO {{value}}%",
  ai_advice_alternatives: "Alternatives",
  ai_advice_risks: "Risk Alerts",
  ai_advice_enemy_prediction: "Enemy Prediction",
  ai_advice_confidence_value: "Conf {{value}}%",
  ai_advice_no_prediction: "Not enough data for prediction",
  ai_advice_threat_high: "High",
  ai_advice_threat_medium: "Med",
  ai_advice_threat_low: "Low",
  ai_advice_tendency: "Play Tendency",
  ai_advice_confidence_label: "Conf {{label}}",
  ai_advice_no_tendency: "No enemy action observed yet; no style judgment",
  msg_scope_all: "Everyone",
  msg_scope_following: "People I Follow",
  msg_scope_none: "Off",
  msg_follower_receive: "Receive",
  msg_follower_never: "Never notify",
  msg_audience_all: "Everyone",
  msg_audience_following: "People I Follow",
  msg_audience_mutual: "Mutual Follows",
  msg_audience_none: "Off",
  feedback_type_data_error: "Data Error",
  feedback_type_ui_issue: "UI Issue",
  feedback_type_feature_request: "Feature Request",
  feedback_type_other: "Other",
  feedback_status_pending: "Pending",
  feedback_status_in_progress: "In Progress",
  feedback_status_pending_verification: "Pending Verification",
  feedback_status_closed: "Closed",
  lineup_code_invalid_format: "Invalid lineup code format",
  lineup_code_pet_not_found: "Pet with baseConfId={{id}} not found; skipped",
  lineup_code_skill_counter: "Skill ID {{id}} of {{name}} is a counter skill ({{counter}}); ignored",
  lineup_code_skill_not_found: "Skill game_skill_id={{id}} not found in the local dex; ignored",
  lineup_code_pet_no_base_conf_id: 'Pet "{{name}}" has no game_base_conf_id; slot not encoded',
  lineup_code_usage_hint: "How to use: copy the entire content and paste it into the in-game team import screen.",
  conversation_time_hours_ago_format: "{{hours}} hours ago",
  conversation_time_days_ago_format: "{{days}} days ago",
  pet_build_sync_empty_local: "No local pet builds to upload",
  pet_build_sync_uploaded_format: "Uploaded {{count}} pet builds to the cloud",
  pet_build_sync_uploaded_format_one: "Uploaded {{count}} pet build to the cloud",
  pet_build_sync_uploaded_format_other: "Uploaded {{count}} pet builds to the cloud",
  pet_build_sync_nothing: "Nothing to sync yet (create and save a pet build first)",
  pet_build_sync_incremental_done: "Incremental sync complete: {{upserted}} builds uploaded{{deletedPart}}",
  pet_build_sync_deleted_part: ", {{count}} deleted",
  pet_build_sync_deleted_part_one: ", {{count}} deleted",
  pet_build_sync_deleted_part_other: ", {{count}} deleted",
  support_thanks_mock: "Thank you for your support! (Payment feature in development)",
  support_amount_yuan: "{{amount}} yuan",
  proposal_tab_all: "All Proposals",
  ai_advice_switch_pet: "Suggest switching to: {{name}}",
  ai_advice_switch_pet_missing: "Suggest switching (target pet data missing)",
  ai_advice_resonance_only: "Use Resonance Magic this turn (no other action)",
  ai_advice_use_skill: "Suggested skill: {{name}}",
  ai_advice_use_skill_missing: "Suggest using a skill (data missing)",
  ai_advice_engine_default: "Engine suggestion: proceed with this turn's action",
  ai_advice_no_operable_pet: "No operable pet",
  ai_advice_fallback_switch_low_hp: "Suggest switching to: {{name}} (current HP is low; switch to a healthier pet)",
  ai_advice_fallback_skill_top: "Suggested skill: {{name}} (highest power available)",
  ai_advice_fallback_skill_charge: "Use {{name}} first to build up energy",
  ai_advice_fallback_default: "Proceed with a skill action",
  speed_line_nature_up: "Nature+",
  speed_line_nature_neutral: "Neutral",
  speed_line_nature_down: "Nature-",
  speed_line_need_my_lineup: "Complete your lineup before analyzing",
  speed_line_need_enemy_lineup: "Complete the enemy lineup before analyzing",
  speed_line_lead_us: "Lead with {{myName}} (Speed {{mySpeed}} > enemy max {{enemyMax}}, secures the first move).",
  speed_line_lead_enemy: "Enemy {{enemyName}} may move first (min {{enemyMin}} > our {{mySpeed}}); avoid a head-on first turn or lead with a high-resistance pet.",
  speed_line_lead_close: "Speeds are close: our {{myName}} at {{mySpeed}} vs enemy {{enemyName}} ({{range}}) is uncertain; infer from nature/IVs.",
  local_ai_battle_no_weather: "No weather",
  local_ai_battle_weather_turns_left: " ({{turns}} turns left)",
  local_ai_battle_reason_mcts_stats: "Based on MCTS statistics of the current session (win rate = mean return approximation, GTO frequency = visit ratio).",
  local_ai_battle_reason_mcts_search: "Based on MCTS search of the current session (full runtime energy/HP preserved).",
  local_ai_battle_reason_fallback: "Engine search unavailable; fell back to local heuristics.",
  local_ai_battle_alt_skill: "Skill {{name}} (cost {{cost}})",
  local_ai_battle_alt_switch: "Switch to {{name}}",
  local_ai_battle_risk_my_low_hp: "Our active pet is below 30% HP; watch for switch windows",
  local_ai_battle_risk_enemy_low_hp: "Enemy active pet is low on HP; consider focusing it down",
  local_ai_battle_advice_summary: "Natural turn {{round}}: our alive {{myAlive}}/{{myTotal}}, enemy {{enemyAlive}}/{{enemyTotal}}; now {{myPet}} vs {{enemyPet}}",
  local_ai_battle_pet_state: "{{name}} (HP {{hp}}/{{maxHp}}, energy {{energy}}/{{energyCap}})",
  local_ai_battle_pet_state_enemy: "{{name}} (HP {{hp}}/{{maxHp}})",
  local_ai_battle_no_active_pet: "no active pet",
  local_ai_battle_none: "none",
  local_ai_battle_grade_label: "AI difficulty",
  local_ai_battle_grade_free: "Novice",
  local_ai_battle_grade_standard: "Standard",
  local_ai_battle_grade_elite: "Elite",
  local_ai_battle_grade_switch_hint: "Changing difficulty restarts the battle",
  local_ai_battle_round_status: "Natural turn {{round}}",
  local_ai_battle_lives_status: "Alive \u2014 us {{myAlive}}/{{myTotal}} \xB7 enemy {{enemyAlive}}/{{enemyTotal}}",
  local_ai_battle_current_fainted: "Current pet has fainted",
  local_ai_battle_skill_stats: "Pwr {{power}} \xB7 {{category}} \xB7 Cost {{cost}}",
  self_battle_pet_details: "Pet details",
  self_battle_fainted_suffix: " (fainted)",
  self_battle_export_lineup_section: "\u2550\u2550Joined lineup configs\u2550\u2550",
  self_battle_export_me: "Me: {{code}}",
  self_battle_export_state_section: "\u2550\u2550Battle start state\u2550\u2550",
  self_battle_export_phase: "Phase: {{phase}}",
  self_battle_export_turn: "Turn: {{turn}}",
  self_battle_export_home_side: "Home side {{side}}",
  self_battle_home_unset: "unset",
  self_battle_export_weather: "Weather: {{weather}}{{turns}}",
  self_battle_export_lives: "{{team1}} lives: {{lives1}} | {{team2}} lives: {{lives2}}",
  self_battle_export_winner: "Winner: {{side}}",
  self_battle_export_selected_log: "\u2550\u2550\u2550\u2550\u2550 Selected turn log \u2550\u2550\u2550\u2550\u2550",
  self_battle_export_all_log: "\u2550\u2550\u2550\u2550\u2550 Full turn log \u2550\u2550\u2550\u2550\u2550",
  battle_assistant_title: "Battle Assistant",
  assistant_lead_mine: "[Our lead suggestion] {{name}}: {{pct}}",
  assistant_lead_alts: "  Alternatives: {{alts}}",
  assistant_lead_enemy: "[Enemy lead prediction] {{name}}: {{pct}}",
  assistant_lead_scoring: "Scored by a multi-dimensional damage matrix: attack \xD7 defense \xD7 coverage \xD7 speed",
  assistant_speed_summary: "Our fastest:  {{speed}}",
  battle_assistant_team_count: "{{name}} ({{count}}/6 pets)",
  battle_assistant_team_count_one: "{{name}} ({{count}}/6 pets)",
  battle_assistant_team_count_other: "{{name}} ({{count}}/6 pets)",
  battle_assistant_magic_prefix: "Resonance Magic \xB7 {{name}}",
  battle_assistant_magic_configured: "configured",
  battle_assistant_no_magic: "No resonance magic",
  battle_assistant_nature_fallback: "Toxic",
  battle_assistant_select_team_hint: "Pick one side (6 slots) from your team library first; if you have no team, create one on the Teams page.",
  battle_assistant_slot_reselect_hint: "Click to reselect \xB7 long-press to clear",
  battle_assistant_remove_slot: "Remove this slot",
  battle_assistant_slot_pick: "Pick",
  battle_assistant_speed_range: "Speed {{range}}",
  battle_assistant_iv_range: "Speed IVs: {{range}}",
  battle_assistant_team_attendance: "{{count}}/6 pets fielded",
  battle_assistant_team_attendance_one: "{{count}}/6 pets fielded",
  battle_assistant_team_attendance_other: "{{count}}/6 pets fielded",
  battle_assistant_team_not_full: " (fewer than 6 pets, cannot select)",
  battle_assistant_legend_mine: "Ours (determined)",
  battle_assistant_legend_enemy: "Enemy (speed range)",
  pet_build_list_title: "Pet Builds",
  pet_build_list_bloodline_leader: "Leader bloodline",
  pet_build_list_bloodline_type: "{{type}} bloodline",
  pet_build_list_restore_done: "Restored {{count}} builds from cloud",
  pet_build_list_restore_done_one: "Restored {{count}} build from cloud",
  pet_build_list_restore_done_other: "Restored {{count}} builds from cloud",
  pet_build_list_restore_skipped_part: ", {{count}} skipped due to unmatchable pet data",
  pet_build_list_restore_skipped_part_one: ", {{count}} skipped due to unmatchable pet data",
  pet_build_list_restore_skipped_part_other: ", {{count}} skipped due to unmatchable pet data",
  pet_build_list_sync_failed: "Cloud sync failed, please retry later (login and a reachable server required)",
  pet_build_list_last_sync: "Last sync {{time}}",
  pet_build_list_never_synced: "Never synced",
  pet_build_list_sync_full: "Upload all",
  pet_build_list_sync_incremental: "Upload changes",
  pet_build_list_sync_restore: "Restore from cloud",
  pet_build_list_create: "+ New build",
  pet_build_list_all_types: "All types",
  pet_build_list_empty: 'No builds yet. Tap "New build" to start.',
  pet_build_list_empty_filtered: "No matching builds",
  pet_build_list_shared_badge: "Shared",
  pet_build_list_nature_none: "No nature",
  pet_build_list_skill_count: "{{count}}/4 skills",
  pet_build_list_skill_count_one: "{{count}}/4 skills",
  pet_build_list_skill_count_other: "{{count}}/4 skills",
  pet_build_list_view: "Details",
  msg_default_peer_nickname: "Player",
  conversation_time_weekday_0: "Sun",
  conversation_time_weekday_1: "Mon",
  conversation_time_weekday_2: "Tue",
  conversation_time_weekday_3: "Wed",
  conversation_time_weekday_4: "Thu",
  conversation_time_weekday_5: "Fri",
  conversation_time_weekday_6: "Sat",
  not_found_title: "Page not found",
  not_found_subtitle: "The page you are looking for does not exist or has been removed",
  not_found_back_home: "Back to Home",
  win_home_entry_pets_label: "Pet Dex",
  win_home_entry_pets_desc: "Browse all pets and forms",
  win_home_entry_skills_label: "Skill Lookup",
  win_home_entry_skills_desc: "Skill attributes / categories / learn paths",
  win_home_entry_party_label: "Team Builder",
  win_home_entry_party_desc: "6-slot teams with weakness analysis",
  win_home_entry_calculator_label: "Damage Calc",
  win_home_entry_calculator_desc: "Two-way damage simulation",
  win_home_entry_typechart_label: "Type Matchups",
  win_home_entry_typechart_desc: "Full 18-type effectiveness table",
  win_home_entry_data_label: "Pet Ratings",
  win_home_entry_data_desc: "Overall rating rankings",
  win_home_hero_subtitle: "Windows desktop \xB7 Local data and battle features work out of the box; configure a server in Settings for online features",
  win_home_hero_stats: "{{families}} pet families \xB7 {{skills}} skills \xB7 18-type chart built in",
  win_home_capability_local: "Local capabilities out of the box: seed data (pets/skills/matchups/terms/ratings) ships with the app, no network needed; Self Combat and AI Battle run on the local engine and work offline.",
  win_home_capability_online: 'Online battles (matchmaking / custom rooms), messaging and the battle assistant are built in: configure the server address under "Settings \u2192 Server / Gateway" and sign in to use them.',
  win_settings_app_version: "App version",
  win_settings_app_name: "App name",
  win_settings_link_about: "About this app",
  win_settings_link_about_desc: "Features / announcements / invitations / support the author",
  win_settings_link_announcements: "Announcements",
  win_settings_link_announcements_desc: "Release updates and data announcements",
  win_settings_link_feedback: "Feedback",
  win_settings_link_feedback_desc: "Report issues and suggestions (login required)",
  win_settings_link_proposals: "My data proposals",
  win_settings_link_proposals_desc: "Submit and track data correction proposals (login required)",
  win_settings_storage_title: "Storage",
  win_settings_storage_desc_whitelist: "\xB7 Cleaning only removes regenerable caches; teams (loy.teams.v1), drafts, pet builds, login state, theme, language, gateway and assistant configs are all whitelisted and kept.",
  win_settings_storage_desc_seed: "\xB7 Seed data (pets/skills/matchups/terms/ratings) ships with the app, read-only and offline.",
  win_settings_storage_desc_teams: '\xB7 Local teams persist in the app data directory teams.json (save_teams/load_teams/delete_team commands, ADR-005 \xA73.4); browser local storage is only a sync mirror fallback; "Clean cache" never touches that file.',
  win_settings_theme_persist_hint: " (preference persists locally, same source as the web version)",
  battle_event_counter: "Counter!",
  battle_event_crit: " Crit!",
  battle_event_combo: " ({{num}} hits)",
  battle_event_damage: "{{name}} {{prefix}}{{skill}} \u2192 {{target}} -{{num}}{{crit}}{{combo}} ({{hp}} HP)",
  battle_event_faint: "{{name}} fainted",
  battle_event_revive: "{{name}} revived ({{num}} HP)",
  battle_event_switch_in: "Sent in {{name}}",
  battle_event_resonance: "{{name}} Resonance ({{label}})",
  battle_event_leader_transform: "{{name}} Leader-Transformed!",
  battle_event_form_transform: "{{name}} Form-Shifted",
  battle_event_status_applied: "{{name}} was afflicted with {{label}}{{stacks}}",
  battle_event_stacks: " ({{num}} stacks)",
  battle_event_status_tick: "{{name}} {{label}} -{{num}}",
  battle_event_status_cleared: "{{name}} status cleared",
  battle_event_weather_clear: "Weather cleared (sunny)",
  battle_event_weather: "Weather: {{label}} ({{num}} turns)",
  battle_event_mark_applied: "{{name}} applied {{label}} Mark{{stacks}}",
  battle_event_mark_consumed: "{{name}} detonated {{label}} Mark{{stacks}}",
  battle_event_stat_changed: "{{name}} {{label}} {{delta}}",
  battle_event_trait: '{{name}} trait "{{trait}}" triggered ({{brief}})',
  battle_event_skill_used: '{{name}} {{prefix}}{{label}} "{{skill}}"',
  battle_event_unknown: "Unknown event: {{kind}}",
  battle_event_resonance_willpower: "Willpower",
  battle_event_resonance_evolution: "Evolution Power",
  battle_event_resonance_photosynthesis: "Photosynthesis Heal",
  battle_event_status_poison: "Poison",
  battle_event_status_burn: "Burn",
  battle_event_status_freeze: "Freeze",
  battle_event_status_parasite: "Parasite",
  battle_event_status_stun: "Stun",
  battle_event_status_paralysis: "Paralysis",
  battle_event_weather_none: "Sunny",
  battle_event_mark_wet: "Soaked",
  battle_event_mark_dragon: "Dragon",
  battle_event_mark_charge: "Charge",
  battle_event_mark_wind: "Wind",
  battle_event_mark_electric: "Electric",
  battle_event_mark_photo: "Light",
  battle_event_mark_attack: "Attack",
  battle_event_mark_sprout: "Sprout",
  battle_event_mark_slow: "Slow",
  battle_event_mark_spirit: "Spirit",
  battle_event_mark_meteor: "Meteor",
  battle_event_mark_poison: "Venom",
  battle_event_mark_thorn: "Thorn",
  battle_event_mark_electric_induction: "Static",
  battle_event_mark_dark_surge: "Dark Surge",
  battle_event_stat_attack: "Atk",
  battle_event_stat_magic_attack: "Mag Atk",
  battle_event_stat_defense: "Def",
  battle_event_stat_magic_defense: "Mag Def",
  battle_event_stat_speed: "Speed",
  battle_event_stat_power: "Skill Power",
  battle_event_category_defense: "Defense",
  battle_event_category_status: "Status",
  battle_view_mark_wet: "Drenched",
  battle_view_mark_dragon: "Dragon Maw",
  battle_view_mark_charge: "Charged",
  battle_view_mark_wind: "Gale",
  battle_view_mark_electric: "Electrified",
  battle_view_mark_photo: "Light Burst",
  battle_view_mark_attack: "Fierce Strike",
  battle_view_mark_sprout: "Budding",
  battle_view_mark_spirit: "Spirit Breeze",
  battle_view_mark_slow: "Slow",
  battle_view_mark_meteor: "Meteor",
  battle_view_mark_poison: "Venom",
  battle_view_mark_thorn: "Thorns",
  battle_view_mark_electric_induction: "Static Exit",
  battle_view_mark_dark_surge: "Dark Surge",
  battle_view_devotion_doze: "Doze",
  battle_view_devotion_fly_cut: "Fly Cut",
  battle_view_devotion_cocoon: "Cocoon",
  battle_view_devotion_bind: "Bind",
  battle_view_devotion_swarm: "Swarm",
  home_ad_badge: "Ad",
  home_ad_placeholder_title: "Ad slot for rent (doge)"
};

// ../web-app/src/i18n/index.ts
instance.use(Browser).use(initReactI18next).init({
  resources: {
    "zh-CN": { translation: zh_CN_default },
    "en-US": { translation: en_US_default }
  },
  fallbackLng: "zh-CN",
  supportedLngs: ["zh-CN", "en-US"],
  interpolation: {
    escapeValue: false
    // React 已自动转义
  },
  detection: {
    order: ["localStorage", "navigator"],
    lookupLocalStorage: "loyshowdown_language",
    caches: ["localStorage"]
  }
});

// ../web-app/src/wasm/battleCore.ts
var wasmExports = null;
var battleReady = false;
function requireWasm() {
  if (!battleReady || !wasmExports) {
    throw new Error("battle-core WASM not initialized. Call initBattleWasm() first.");
  }
  return wasmExports;
}
function normalizeTradToSimp(text) {
  try {
    const fn = requireWasm().normalize_trad_to_simp;
    if (!fn) return text;
    return fn(text);
  } catch {
    return text;
  }
}

// src/lib/assistantCapture.ts
var KEY_NS = "loyshowdown_desktop_assistant";
var TARGET_PROCESS_KEY = `${KEY_NS}.targetProcess`;
var HOTKEY_KEY = `${KEY_NS}.hotkey`;
var ONBOARDED_KEY = `${KEY_NS}.onboarded`;
var SAMPLE_CONTRIBUTION_KEY = `${KEY_NS}.sampleContribution`;
var SAMPLE_PUSH_KEY = `${KEY_NS}.samplePush`;

// ../../../node_modules/.pnpm/@tauri-apps+api@2.11.1/node_modules/@tauri-apps/api/external/tslib/tslib.es6.js
function __classPrivateFieldGet(receiver, state, kind, f) {
  if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a getter");
  if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
  return kind === "m" ? f : kind === "a" ? f.call(receiver) : f ? f.value : state.get(receiver);
}
function __classPrivateFieldSet(receiver, state, value, kind, f) {
  if (kind === "m") throw new TypeError("Private method is not writable");
  if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a setter");
  if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot write private member to an object whose class did not declare it");
  return kind === "a" ? f.call(receiver, value) : f ? f.value = value : state.set(receiver, value), value;
}

// ../../../node_modules/.pnpm/@tauri-apps+api@2.11.1/node_modules/@tauri-apps/api/core.js
var _Channel_onmessage;
var _Channel_nextMessageIndex;
var _Channel_pendingMessages;
var _Channel_messageEndIndex;
var _Resource_rid;
var SERIALIZE_TO_IPC_FN = "__TAURI_TO_IPC_KEY__";
function transformCallback(callback, once = false) {
  return window.__TAURI_INTERNALS__.transformCallback(callback, once);
}
var Channel = class {
  constructor(onmessage) {
    _Channel_onmessage.set(this, void 0);
    _Channel_nextMessageIndex.set(this, 0);
    _Channel_pendingMessages.set(this, []);
    _Channel_messageEndIndex.set(this, void 0);
    __classPrivateFieldSet(this, _Channel_onmessage, onmessage || (() => {
    }), "f");
    this.id = transformCallback((rawMessage) => {
      const index2 = rawMessage.index;
      if ("end" in rawMessage) {
        if (index2 == __classPrivateFieldGet(this, _Channel_nextMessageIndex, "f")) {
          this.cleanupCallback();
        } else {
          __classPrivateFieldSet(this, _Channel_messageEndIndex, index2, "f");
        }
        return;
      }
      const message = rawMessage.message;
      if (index2 == __classPrivateFieldGet(this, _Channel_nextMessageIndex, "f")) {
        __classPrivateFieldGet(this, _Channel_onmessage, "f").call(this, message);
        __classPrivateFieldSet(this, _Channel_nextMessageIndex, __classPrivateFieldGet(this, _Channel_nextMessageIndex, "f") + 1, "f");
        while (__classPrivateFieldGet(this, _Channel_nextMessageIndex, "f") in __classPrivateFieldGet(this, _Channel_pendingMessages, "f")) {
          const message2 = __classPrivateFieldGet(this, _Channel_pendingMessages, "f")[__classPrivateFieldGet(this, _Channel_nextMessageIndex, "f")];
          __classPrivateFieldGet(this, _Channel_onmessage, "f").call(this, message2);
          delete __classPrivateFieldGet(this, _Channel_pendingMessages, "f")[__classPrivateFieldGet(this, _Channel_nextMessageIndex, "f")];
          __classPrivateFieldSet(this, _Channel_nextMessageIndex, __classPrivateFieldGet(this, _Channel_nextMessageIndex, "f") + 1, "f");
        }
        if (__classPrivateFieldGet(this, _Channel_nextMessageIndex, "f") === __classPrivateFieldGet(this, _Channel_messageEndIndex, "f")) {
          this.cleanupCallback();
        }
      } else {
        __classPrivateFieldGet(this, _Channel_pendingMessages, "f")[index2] = message;
      }
    });
  }
  cleanupCallback() {
    window.__TAURI_INTERNALS__.unregisterCallback(this.id);
  }
  set onmessage(handler) {
    __classPrivateFieldSet(this, _Channel_onmessage, handler, "f");
  }
  get onmessage() {
    return __classPrivateFieldGet(this, _Channel_onmessage, "f");
  }
  [(_Channel_onmessage = /* @__PURE__ */ new WeakMap(), _Channel_nextMessageIndex = /* @__PURE__ */ new WeakMap(), _Channel_pendingMessages = /* @__PURE__ */ new WeakMap(), _Channel_messageEndIndex = /* @__PURE__ */ new WeakMap(), SERIALIZE_TO_IPC_FN)]() {
    return `__CHANNEL__:${this.id}`;
  }
  toJSON() {
    return this[SERIALIZE_TO_IPC_FN]();
  }
};
_Resource_rid = /* @__PURE__ */ new WeakMap();

// ../../../node_modules/.pnpm/@tauri-apps+api@2.11.1/node_modules/@tauri-apps/api/event.js
var TauriEvent;
(function(TauriEvent2) {
  TauriEvent2["WINDOW_RESIZED"] = "tauri://resize";
  TauriEvent2["WINDOW_MOVED"] = "tauri://move";
  TauriEvent2["WINDOW_CLOSE_REQUESTED"] = "tauri://close-requested";
  TauriEvent2["WINDOW_DESTROYED"] = "tauri://destroyed";
  TauriEvent2["WINDOW_FOCUS"] = "tauri://focus";
  TauriEvent2["WINDOW_BLUR"] = "tauri://blur";
  TauriEvent2["WINDOW_SCALE_FACTOR_CHANGED"] = "tauri://scale-change";
  TauriEvent2["WINDOW_THEME_CHANGED"] = "tauri://theme-changed";
  TauriEvent2["WINDOW_CREATED"] = "tauri://window-created";
  TauriEvent2["WINDOW_SUSPENDED"] = "tauri://suspended";
  TauriEvent2["WINDOW_RESUMED"] = "tauri://resumed";
  TauriEvent2["WEBVIEW_CREATED"] = "tauri://webview-created";
  TauriEvent2["DRAG_ENTER"] = "tauri://drag-enter";
  TauriEvent2["DRAG_OVER"] = "tauri://drag-over";
  TauriEvent2["DRAG_DROP"] = "tauri://drag-drop";
  TauriEvent2["DRAG_LEAVE"] = "tauri://drag-leave";
})(TauriEvent || (TauriEvent = {}));

// src/lib/battleFieldRecognition.ts
function parseFirstInt(text) {
  if (!text) return null;
  const m = text.match(/\d+/);
  if (!m) return null;
  const v = Number.parseInt(m[0], 10);
  return Number.isFinite(v) ? v : null;
}
function parseNonNegInt(text) {
  const v = parseFirstInt(text);
  return v == null ? null : Math.max(0, v);
}
function parsePercent(text) {
  const v = parseFirstInt(text);
  return v == null ? null : Math.min(100, Math.max(0, v));
}
function nameKey(name) {
  return normalizeTradToSimp(name).trim();
}
function matchPetIndex(name, rosterNames) {
  if (!name) return null;
  const trimmed = nameKey(name);
  if (!trimmed) return null;
  const keys = rosterNames.map(nameKey);
  const exact = keys.findIndex((n) => n === trimmed);
  if (exact >= 0) return exact;
  const contain = keys.findIndex((n) => n.includes(trimmed) || trimmed.includes(n));
  return contain >= 0 ? contain : null;
}
function prefixOf(scene) {
  return scene === "battle_7skills" ? { ally: "battle7_ally_", enemy: "battle7_enemy_", skill: "battle7_skill_" } : { ally: "ally_", enemy: "enemy_", skill: "skill_" };
}
function rosterToPetRefs(rosterNames) {
  return rosterNames.filter((n) => n.trim().length > 0).map((n) => {
    const bare = n.replace(/（[^）]*）/g, "").trim();
    return { name: n, candidateNames: bare && bare !== n ? [n, bare] : [n] };
  });
}
function parseDigitInt(raw) {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  const v = Number.parseInt(digits, 10);
  return Number.isFinite(v) ? v : null;
}
function parseDigitPercent(raw) {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  const v = Number.parseInt(digits, 10);
  if (!Number.isFinite(v) || v < 0 || v > 100) return null;
  return v;
}
function parseBannerEventsFromResults(results, scene, myRosterNames, enemyRosterNames) {
  const byRegion = new Map(results.map((r) => [r.regionId, r.recognizedText ?? ""]));
  const p = prefixOf(scene);
  const myPets = rosterToPetRefs(myRosterNames);
  const enemyPets = rosterToPetRefs(enemyRosterNames);
  const events = [];
  const push = (side, raw) => {
    if (!raw || !raw.trim() || !isBannerText(raw)) return;
    events.push(parseBannerText(side, raw, sidePetsOf(side, myPets, enemyPets), otherPetsOf(side, myPets, enemyPets)));
  };
  push("my", byRegion.get(`${p.ally}skill_banner`));
  push("enemy", byRegion.get(`${p.enemy}skill_banner`));
  return events;
}
function sidePetsOf(side, myPets, enemyPets) {
  return side === "my" ? myPets : enemyPets;
}
function otherPetsOf(side, myPets, enemyPets) {
  return side === "my" ? enemyPets : myPets;
}
function probeRandomIndicators(scene, results) {
  const byRegion = new Map(results.map((r) => [r.regionId, r.recognizedText ?? ""]));
  const p = prefixOf(scene);
  const indicatorKeys = [`${p.ally}pet_alive_indicator`, `${p.enemy}pet_alive_indicator`];
  const presentKeys = indicatorKeys.filter((k) => (byRegion.get(k) ?? "").trim().length > 0);
  return { presentKeys };
}
function parseFieldFromResults(results, opts) {
  const byRegion = new Map(results.map((r) => [r.regionId, r]));
  const p = prefixOf(opts.scene);
  const digits = opts.digitValues ?? {};
  const myName = byRegion.get(`${p.ally}pet_name`)?.matchedName ?? byRegion.get(`${p.ally}pet_name`)?.recognizedText ?? null;
  const enemyName = byRegion.get(`${p.enemy}pet_name`)?.matchedName ?? byRegion.get(`${p.enemy}pet_name`)?.recognizedText ?? null;
  const myHp = parseDigitInt(digits[`${p.ally}hp_percent`]) ?? parseNonNegInt(byRegion.get(`${p.ally}hp_percent`)?.recognizedText);
  const enemyHp = parseDigitPercent(digits[`${p.enemy}hp_percent`]) ?? parsePercent(byRegion.get(`${p.enemy}hp_percent`)?.recognizedText);
  const myEnergy = parseDigitInt(digits[`${p.ally}pet_energy`]) ?? parseNonNegInt(byRegion.get(`${p.ally}pet_energy`)?.recognizedText);
  const enemyEnergy = parseDigitInt(digits[`${p.enemy}pet_energy`]) ?? parseNonNegInt(byRegion.get(`${p.enemy}pet_energy`)?.recognizedText);
  const skillNames = [];
  const skillDamages = {};
  const maxSlot = opts.scene === "battle_7skills" ? 7 : 4;
  for (let slot = 1; slot <= maxSlot; slot++) {
    const name = byRegion.get(`${p.skill}${slot}_name`)?.recognizedText?.trim();
    if (!name) continue;
    skillNames.push(name);
    const nccDigits = digits[`${p.skill}${slot}_damage`];
    const digitDamage = nccDigits ? parseFirstInt(nccDigits) : null;
    const ocrDamage = parseFirstInt(byRegion.get(`${p.skill}${slot}_damage`)?.recognizedText);
    const damage = digitDamage ?? ocrDamage;
    if (damage != null && damage > 0) {
      skillDamages[name] = damage;
    }
  }
  return {
    myActiveIdx: matchPetIndex(myName, opts.myRosterNames ?? []),
    enemyActiveIdx: matchPetIndex(enemyName, opts.enemyRosterNames ?? []),
    myPetName: myName?.trim() || null,
    enemyPetName: enemyName?.trim() || null,
    myHp,
    enemyHpPercent: enemyHp,
    myEnergy,
    enemyEnergy,
    mySkillNames: skillNames,
    mySkillDamages: skillDamages,
    bannerEvents: parseBannerEventsFromResults(
      results,
      opts.scene,
      opts.myRosterNames ?? [],
      opts.enemyRosterNames ?? []
    ),
    digitValues: digits,
    sourceHash: opts.sourceHash ?? null,
    scene: opts.scene
  };
}
var SELECTION_PLACEHOLDER_FRAMES = 3;
var PLACEHOLDER_DEGRADE_LIMIT = 3;
var ADVANCE_FAIL_LIMIT = 3;
var BannerTurnDriver = class {
  consumedEventRaw = /* @__PURE__ */ new Set();
  pendingTurnActions = [null, null];
  selectionPhaseFrames = 0;
  placeholderAdvanceCount = 0;
  advanceFailCount = 0;
  degraded = false;
  /** 最近一次推进失败/降级原因（诊断）。 */
  lastError = "";
  /** 已消费的事件原文（回合归组展示用，Android consumedEventRaw 同语义）。 */
  get consumedEvents() {
    return [...this.consumedEventRaw];
  }
  get isDegraded() {
    return this.degraded;
  }
  /** 重置全会话状态（新对局/结算收尾）。 */
  reset() {
    this.consumedEventRaw.clear();
    this.pendingTurnActions = [null, null];
    this.selectionPhaseFrames = 0;
    this.placeholderAdvanceCount = 0;
    this.advanceFailCount = 0;
    this.degraded = false;
    this.lastError = "";
  }
  /**
   * 消费本帧横幅事件 + 非横幅战场帧边界信号。
   *
   * @param events 本帧解析出的横幅事件（parseBannerEventsFromResults 产物）
   * @param isSkillPanelFrame 是否非横幅战场帧（技能面板在场 = 回合边界信号）
   * @returns 本帧推进结果
   */
  consumeFrame(events, isSkillPanelFrame) {
    for (const event of events) {
      if (this.consumedEventRaw.has(event.raw)) continue;
      this.consumedEventRaw.add(event.raw);
      const action = this.inferTurnAction(event);
      if (!action) continue;
      const sideIdx = event.side === "my" ? 0 : 1;
      const existing = this.pendingTurnActions[sideIdx];
      if (existing === null) {
        this.pendingTurnActions[sideIdx] = action;
      } else if (existing.kind !== action.kind) {
        this.lastError = `\u540C\u4FA7\u4E3B\u64CD\u4F5C\u51B2\u7A81\uFF1A\u5DF2\u6709 ${existing.kind}\uFF0C\u540E\u5230 ${action.kind} \u4E0D\u8986\u76D6`;
      }
    }
    const both = this.pendingTurnActions[0] !== null && this.pendingTurnActions[1] !== null;
    if (this.degraded) {
      if (!both) return { status: "degraded", reason: this.lastError };
      this.placeholderAdvanceCount = 0;
      this.advanceFailCount = 0;
      this.degraded = false;
      this.lastError = "\u964D\u7EA7\u590D\u4F4D\uFF1A\u53CC\u4FA7\u771F\u5B9E\u4E3B\u64CD\u4F5C\u91CD\u73B0\uFF08\u6A2A\u5E45\u771F\u503C\u56DE\u5347\uFF09\uFF0C\u6062\u590D\u63A8\u8FDB";
    }
    if (both) return this.tryAdvance();
    if (isSkillPanelFrame && this.hasTurnActivity()) {
      this.selectionPhaseFrames += 1;
      if (this.selectionPhaseFrames >= SELECTION_PLACEHOLDER_FRAMES) {
        this.selectionPhaseFrames = 0;
        return this.tryAdvance(true);
      }
    } else if (isSkillPanelFrame) {
      this.selectionPhaseFrames = 0;
    }
    return { status: "waiting", reason: "\u7B49\u5F85\u53CC\u4FA7\u6A2A\u5E45\u4E8B\u4EF6" };
  }
  /** 本回合是否已有横幅活动（任一侧缓冲非空）。 */
  hasTurnActivity() {
    return this.pendingTurnActions[0] !== null || this.pendingTurnActions[1] !== null;
  }
  /** 横幅事件 → 回合动作（特性/投降/未知旁路返回 null）。 */
  inferTurnAction(event) {
    switch (event.type) {
      case "use_skill":
        return { kind: "use_skill", skillName: event.skillName, star: event.star };
      case "switch":
        return { kind: "switch_pet", petName: event.pet?.name ?? null };
      default:
        return null;
    }
  }
  /**
   * 尝试用回合缓冲推进（onAdvance 回调）。
   *
   * 就绪判定：双侧动作齐全；占位推进（allowPlaceholder=true）要求至少一侧已收集，
   * 缺失侧 resonance_only 占位（引擎既有动作类型，保 turn 计数与换人同步）；
   * 占位累计 ≥ PLACEHOLDER_DEGRADE_LIMIT → 降级（不再推进，防在错位基线上累积）。
   */
  tryAdvance(allowPlaceholder = false) {
    if (this.degraded) return { status: "degraded", reason: this.lastError };
    let myAction = this.pendingTurnActions[0];
    let enemyAction = this.pendingTurnActions[1];
    const ready = myAction !== null && enemyAction !== null;
    let placeholder = false;
    if (!ready) {
      if (!(allowPlaceholder && (myAction !== null || enemyAction !== null))) {
        return { status: "waiting", reason: "\u53CC\u4FA7\u52A8\u4F5C\u672A\u51D1\u9F50\u4E14\u4E0D\u6EE1\u8DB3\u5360\u4F4D\u6761\u4EF6" };
      }
      this.placeholderAdvanceCount += 1;
      if (this.placeholderAdvanceCount >= PLACEHOLDER_DEGRADE_LIMIT) {
        this.degraded = true;
        this.lastError = `\u5360\u4F4D\u63A8\u8FDB\u7D2F\u8BA1 ${this.placeholderAdvanceCount} \u6B21\uFF08\u2265${PLACEHOLDER_DEGRADE_LIMIT}\uFF09\uFF0C\u955C\u50CF\u964D\u7EA7\u505C\u63A8`;
        this.clearTurnBuffer();
        return { status: "degraded", reason: this.lastError };
      }
      placeholder = true;
      if (myAction === null) myAction = { kind: "resonance_only" };
      if (enemyAction === null) enemyAction = { kind: "resonance_only" };
    }
    if (myAction === null || enemyAction === null) {
      return { status: "waiting", reason: "\u53CC\u4FA7\u52A8\u4F5C\u672A\u51D1\u9F50" };
    }
    this.clearTurnBuffer();
    let advanced = false;
    try {
      advanced = this.onAdvance?.(myAction, enemyAction, placeholder) !== false;
    } catch (e) {
      this.lastError = `\u63A8\u8FDB\u56DE\u8C03\u5F02\u5E38: ${String(e)}`;
      advanced = false;
    }
    if (!advanced) {
      this.advanceFailCount += 1;
      this.lastError = this.advanceFailCount >= ADVANCE_FAIL_LIMIT ? `\u63A8\u8FDB\u5931\u8D25\u8FDE\u7EED ${this.advanceFailCount} \u6B21\uFF08\u2265${ADVANCE_FAIL_LIMIT}\uFF0CP0\uFF1B\u7B49\u7ED3\u7B97\u5E27\u81EA\u6108\u4E0D\u786C\u6740\u4F1A\u8BDD\uFF09` : `\u63A8\u8FDB\u5931\u8D25 #${this.advanceFailCount}`;
      return { status: "waiting", reason: this.lastError };
    }
    this.advanceFailCount = 0;
    return { status: "advanced", placeholder };
  }
  /** 推进回调（构造注入；返回 false = 推进失败计入失败连击）。 */
  onAdvance = null;
  /** 清空回合缓冲（推进/降级后调用；consumedEventRaw 保留供回合归组展示）。 */
  clearTurnBuffer() {
    this.pendingTurnActions = [null, null];
    this.selectionPhaseFrames = 0;
  }
};

// smoke_8b.ts
var pass = 0;
function ok(name, cond) {
  if (!cond) {
    console.error(`FAIL ${name}`);
    process.exitCode = 1;
  } else {
    pass += 1;
  }
}
var MY = [{ name: "\u88F4\u5361", candidateNames: ["\u88F4\u5361"] }];
var ENEMY = [{ name: "\u5E7B\u5F71\u7075\u83C7", candidateNames: ["\u5B8C\u7F8E\u7684\u5E7B\u5F71\u7075\u83C7", "\u5E7B\u5F71\u7075\u83C7"] }];
{
  ok("noise rejected", parseBannerText("my", "\u9632\u5FA1\u5854\u5269\u4F593\u79D2", MY, ENEMY).type === "unknown");
  const noise = parseBannerText("my", "\u9632\u5FA1\u5854\u5269\u4F593\u79D2", MY, ENEMY);
  ok("noise flagged", noise.droppedAsNoise === true);
  ok("isBannerText whitelist", isBannerText("\u529B\u7AED") && !isBannerText("\u5269\u4F593\u79D2"));
  ok("markers count", BANNER_MARKERS.length === 6);
  const sk = parseBannerText("enemy", "\u5B8C\u7F8E\u7684\u5E7B\u5F71\u7075\u83C7\u4F7F\u51FA\u4E86\u26054\u6298\u5C04!", MY, ENEMY);
  ok("skill type", sk.type === "use_skill");
  if (sk.type === "use_skill") {
    ok("skill pet suffix match", sk.pet?.name === "\u5E7B\u5F71\u7075\u83C7");
    ok("skill star", sk.star === 4);
    ok("skill name", sk.skillName === "\u6298\u5C04");
    ok("not counter", sk.isCounter === false);
  }
  const counter = parseBannerText("my", "\u88F4\u5361\u4F7F\u51FA\u4E86\u26052\u5E94\u5BF9!\u8FC5\u96F7!", MY, ENEMY);
  if (counter.type === "use_skill") {
    ok("counter flagged", counter.isCounter === true);
    ok("counter skill name", counter.skillName === "\u8FC5\u96F7");
  } else ok("counter type", false);
  const typo = parseBannerText("my", "\u88F4\u5361\u4F7F\u4FBF\u51FA\u4E86\u26051\u649E\u51FB\uFF01", MY, ENEMY);
  ok("normalize typo skill", typo.type === "use_skill");
  const sw = parseBannerText("enemy", "\u5BF9\u624B\u53EC\u5524\u4E86\u88F4\u5361!", MY, ENEMY);
  if (sw.type === "switch") {
    ok("switch pet", sw.pet?.name === "\u88F4\u5361");
    ok("switch player", sw.player === "\u5BF9\u624B");
  } else ok("switch type", false);
  const trait = parseBannerText("my", "\u7279\u6027\uFF1A\u53F8\n\u53DB\u9006\u7684\u5F69\u8679\u72EC\u89D2\u517D\u4F7F\u51FA\u4E86\u26054\u6298\u5C04!", MY, ENEMY);
  ok("multi-line first hit trait", trait.type === "trait");
  if (trait.type === "trait") ok("trait name", trait.traitName === "\u53F8");
  ok("surrender", parseBannerText("enemy", "\u5BF9\u624B\u5DF2\u6295\u964D...", MY, ENEMY).type === "surrender");
}
{
  const mkSkill = (side, raw) => ({ type: "use_skill", side, raw, pet: null, star: 1, skillName: raw, isCounter: false });
  const d1 = new BannerTurnDriver();
  let advances = 0;
  d1.onAdvance = () => {
    advances += 1;
    return true;
  };
  const r1 = d1.consumeFrame([mkSkill("my", "A\u4F7F\u51FA\u4E86\u649E\u51FB!")], false);
  ok("single side waits", r1.status === "waiting");
  const r2 = d1.consumeFrame([mkSkill("enemy", "B\u4F7F\u51FA\u4E86\u6298\u5C04!"), mkSkill("enemy", "B\u4F7F\u51FA\u4E86\u6298\u5C04!")], false);
  ok("both sides advance", r2.status === "advanced" && r2.placeholder === false);
  ok("advance callback once", advances === 1);
  const r3 = d1.consumeFrame([mkSkill("my", "A\u4F7F\u51FA\u4E86\u649E\u51FB!")], false);
  ok("dup raw not reconsumed", r3.status === "waiting" && advances === 1);
  const d2 = new BannerTurnDriver();
  d2.consumeFrame([mkSkill("my", "A1")], false);
  const rg = d2.consumeFrame([mkSkill("my", "A2")], false);
  ok("same-side guard waits", rg.status === "waiting");
  const d3 = new BannerTurnDriver();
  let placeholderSeen = false;
  d3.onAdvance = (_my, _enemy, placeholder) => {
    placeholderSeen = placeholder;
    return true;
  };
  d3.consumeFrame([mkSkill("my", "A")], false);
  d3.consumeFrame([], true);
  d3.consumeFrame([], true);
  const rp = d3.consumeFrame([], true);
  ok("placeholder advance at 3rd frame", rp.status === "advanced" && rp.placeholder === true);
  ok("placeholder flag seen", placeholderSeen);
  const d4 = new BannerTurnDriver();
  d4.onAdvance = () => true;
  for (let i = 0; i < 3; i++) {
    d4.consumeFrame([mkSkill("my", `A${i}`)], false);
    d4.consumeFrame([], true);
    d4.consumeFrame([], true);
    d4.consumeFrame([], true);
  }
  const rs = d4.consumeFrame([mkSkill("my", "Z")], false);
  ok("single-side real action keeps degraded", rs.status === "degraded");
  const rd = d4.consumeFrame([], true);
  ok("degrade after 3 placeholders", rd.status === "degraded");
  const rd2 = d4.consumeFrame([mkSkill("my", "Z2"), mkSkill("enemy", "E2")], false);
  ok("recover on bilateral real actions", rd2.status === "advanced" && !d4.isDegraded);
  d4.consumeFrame([mkSkill("my", "Z3")], false);
  d4.consumeFrame([], true);
  d4.consumeFrame([], true);
  const rp2 = d4.consumeFrame([], true);
  ok("placeholder counter reset after recovery", rp2.status === "advanced" && rp2.placeholder === true);
  const d5 = new BannerTurnDriver();
  d5.onAdvance = () => false;
  const rf = d5.consumeFrame([mkSkill("my", "A"), mkSkill("enemy", "B")], false);
  ok("fail counted", rf.status === "waiting" && d5.lastError.includes("\u63A8\u8FDB\u5931\u8D25"));
  d5.reset();
  ok("reset clears state", !d5.isDegraded && d5.consumedEvents.length === 0);
}
{
  const R = (regionId, recognizedText) => ({
    regionId,
    regionName: regionId,
    type: "text",
    recognizedText,
    confidence: 1,
    success: true,
    suggestions: [],
    confidenceSource: "none"
  });
  const results = [
    R("ally_pet_name", "\u88F4\u5361"),
    R("enemy_pet_name", "\u5E7B\u5F71\u7075\u83C7"),
    R("ally_hp_percent", "55"),
    // OCR 兜底
    R("enemy_hp_percent", "bad"),
    // OCR 失败
    R("skill_1_name", "\u649E\u51FB"),
    R("skill_1_damage", ""),
    // OCR 空 → NCC 补
    R("enemy_pet_energy", "30"),
    R("enemy_pet_alive_indicator", "??"),
    // 图案误 OCR 成文本
    R("ally_skill_banner", "\u88F4\u5361\u4F7F\u51FA\u4E86\u26052\u649E\u51FB!")
  ];
  const parsed = parseFieldFromResults(results, {
    scene: "battle",
    myRosterNames: ["\u88F4\u5361", "\u88D8\u5361"],
    enemyRosterNames: ["\u5E7B\u5F71\u7075\u83C7"],
    digitValues: {
      enemy_hp_percent: "73",
      // backfillHpPercent：NCC 优先于 OCR
      skill_1_damage: "379",
      // 数字 NCC 伤害
      enemy_pet_energy: "88",
      // NCC 能量优先
      ally_hp_percent: "999"
      // 我方为**绝对值**：不设 0-100 上限，NCC 直接采纳
    }
  });
  ok("my hp NCC absolute (no 0-100 clamp)", parsed.myHp === 999);
  ok("enemy hp NCC backfill", parsed.enemyHpPercent === 73);
  const parsedOcrHp = parseFieldFromResults(results, { scene: "battle" });
  ok("my hp OCR fallback when NCC absent", parsedOcrHp.myHp === 55);
  ok("skill damage from NCC", parsed.mySkillDamages["\u649E\u51FB"] === 379);
  ok("enemy energy NCC", parsed.enemyEnergy === 88);
  ok("my energy null when absent", parsed.myEnergy === null);
  ok("my active idx roster match", parsed.myActiveIdx === 0);
  ok("banner event parsed in field result", parsed.bannerEvents.length === 1 && parsed.bannerEvents[0].type === "use_skill");
  ok("digit values passthrough", parsed.digitValues["skill_1_damage"] === "379");
  const probe = probeRandomIndicators("battle", results);
  ok("random indicator probe", probe.presentKeys.length === 1 && probe.presentKeys[0] === "enemy_pet_alive_indicator");
  const p7 = parseFieldFromResults([
    R("battle7_enemy_hp_percent", ""),
    R("battle7_ally_skill_banner", "\u88F4\u5361\u53EC\u5524\u4E86\u88D8\u5361!")
  ], {
    scene: "battle_7skills",
    myRosterNames: ["\u88F4\u5361", "\u88D8\u5361"],
    digitValues: { battle7_enemy_hp_percent: "42" }
  });
  ok("battle7 hp digit", p7.enemyHpPercent === 42);
  ok("battle7 banner prefix", p7.bannerEvents.some((e) => e.type === "switch"));
}
{
  const src = new Uint8Array(32).fill(10);
  const half = resizeBilinear(src, 4, 8, 2, 4);
  ok("resize half constant", half.every((v) => v === 10));
  const a = new Uint8Array(16).map((_, i) => i % 2 === 0 ? 255 : 0);
  ok("ncc self = 1", Math.abs(nccGray(a, 4, 4, a, 4, 4) - 1) < 1e-6);
  const shapes = [
    [
      // '1'
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0
    ],
    [
      // '2'
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      255,
      255,
      255,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      255,
      255,
      255,
      255,
      255,
      255,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0
    ]
  ];
  const m = new DigitMatcher();
  m.templates = shapes.map((s, i) => ({ label: i, w: 10, h: 8, gray: new Uint8Array([...s]) }));
  const gray = new Uint8Array(30 * 16);
  for (let y = 0; y < 8; y++) {
    gray.set(shapes[0].slice(y * 10, y * 10 + 10), (y + 4) * 30 + 2);
    gray.set(shapes[1].slice(y * 10, y * 10 + 10), (y + 4) * 30 + 16);
  }
  const out = m.matchLineThreshold(gray, 30, 16, 96, 0).map(([d]) => d);
  ok("cut+match sequence [0,1]", out.length === 2 && out[0] === 0 && out[1] === 1);
  ok("matchDigitLine joins", matchDigitLine(m, gray, 30, 16).length >= 2);
  const bin = new Uint8Array(10 * 48 * 2).fill(200);
  const entries = ["0", "7"].map((label, i) => ({ label, w: 10, h: 48, offset: i * 10 * 48, length: 10 * 48 }));
  const m2 = new DigitMatcher();
  m2.load(JSON.stringify({ templateSize: 48, entries }), bin);
  ok("load count", m2.templates.length === 2 && m2.templates[1].label === 7);
  let threw = false;
  try {
    new DigitMatcher().load(JSON.stringify({ templateSize: 32, entries }), bin);
  } catch {
    threw = true;
  }
  ok("templateSize mismatch throws", threw);
}
console.log(`smoke: ${pass} assertions passed${process.exitCode ? " (WITH FAILURES)" : ""}`);
/*! Bundled license information:

react/cjs/react.production.js:
  (**
   * @license React
   * react.production.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)

react/cjs/react.development.js:
  (**
   * @license React
   * react.development.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)

use-sync-external-store/cjs/use-sync-external-store-shim.production.js:
  (**
   * @license React
   * use-sync-external-store-shim.production.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)

use-sync-external-store/cjs/use-sync-external-store-shim.development.js:
  (**
   * @license React
   * use-sync-external-store-shim.development.js
   *
   * Copyright (c) Meta Platforms, Inc. and affiliates.
   *
   * This source code is licensed under the MIT license found in the
   * LICENSE file in the root directory of this source tree.
   *)
*/
